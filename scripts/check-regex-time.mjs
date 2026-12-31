import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";
import { caughtIt } from "./lib-selftest.mjs";

/**
 * Refuses a regular expression in the framework's own source that takes more than linear time on
 * a long input.
 *
 * ## The fault it exists for
 *
 * A pattern such as `\d+\.?\d*` or `\s*\[` backtracks over a long run of the characters it
 * repeats. Each start position costs a scan, so the whole match costs the square of the length, or
 * worse. The ReDoS audit of 2026-10-08 timed every regex in the repository and fixed fifteen; a media
 * query pair took 65 s on 5,000 spaces. These patterns read what an author typed, and a checker
 * that hangs on one file stops the whole build.
 *
 * Twice since then a NEW slow pattern reached a branch, written in a review fix, and both times only
 * CodeQL on the pull request saw it. `linearTime.test.ts` guards the patterns fixed before, by name.
 * Nothing guarded the next one. This does, on every run of the gate.
 *
 * ## How it reads a pattern
 *
 * Every regex literal and every `new RegExp("…")` / `RegExp("…")` with a literal source, found by
 * the TypeScript scanner, so a `/` in a string or a comment is never mistaken for one. Tests are
 * left out: their input is the repository's own text.
 *
 * ## How it attacks one
 *
 * No proof, a measurement. Each pattern is run on long runs of every character it names: its
 * literal characters, and one member of each class it uses (`\d` → `1`, `\s` → a space, a tab and
 * NBSP, `\w` and `.` → `a`). A run of pairs of them comes next. Each run is tried bare and after
 * the pattern's own leading literal (`url(`, `<script`), and ends in a character nothing expects,
 * so the engine is made to try, and fail, at every position. Those are the shapes every pattern the
 * audit found slow was caught by.
 *
 * It is a heuristic: a pattern that is slow only on an input built from three characters in a set
 * order can pass. The audit found none of that shape here, and CodeQL still runs on every pull
 * request. What this closes is the common case, and it closes it in the gate, not in review.
 *
 * Each pattern runs in a worker that is killed if it does not answer, because an exponential match
 * never returns at all.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Characters in an attack run. 20k makes a quadratic pattern take seconds and a linear one ~0.2 ms. */
const LENGTH = 20_000;
/** Slower than this on any attack is a fault. Measured: the slowest linear pattern here takes a few ms. */
const LIMIT_MS = 100;
/** A worker that says nothing for this long is stuck in one match. */
const STUCK_MS = 3_000;

/**
 * Patterns left as they are, each with the reason, and each required to still exist.
 *
 * The five the 2026-10-08 audit measured and left on purpose. A stale entry is reported, so an
 * exception cannot outlive the pattern it excuses.
 */
const DECIDED = {
  "packages/css/src/compiler/read.ts ^\\s*(?:--(?:[\\w-]|[\\u0080-\\uFFFF])+|-?(?:[a-zA-Z_]|[\\u0080-\\uFFFF])(?:[\\w-]|[\\u0080-\\uFFFF])*)\\s*:(\\s|$)":
    "cubic on a run of NBSP, but the block reader never hands it one: measured 40k NBSP through `tryReadBlock`, fast (audit 2026-10-08)",
  "packages/css/src/runtime/merge.ts ^(.*)\\{(.*)\\}(.*)$":
    "it reads only the shorthand table this repository generates, never an author's text (audit 2026-10-08)",
  "packages/css/src/compiler/normalise.ts \\s*([+-])\\s*":
    "its input has already passed `AN_B`, a short An+B such as `2n + 1` (audit 2026-10-08)",
  "packages/css/src/adapters/tools.ts ([^./\\\\]+)(\\.[cm]?[jt]sx?)$": "its input is one file path (audit 2026-10-08)",
  "packages/css/src/compiler/rules/selectors.ts [a-zA-Z][\\w-]*$":
    "its input is sliced to the 64 characters before a `(`",
  'packages/check/src/analyze/judge.ts RegExp(`^${route.replace(/:\\w+/g, "[\\\\w-]+")}$`)':
    "a route path with each `:param` turned into `[\\\\w-]+` between literal segments, anchored at both ends; its input is one URL path",
  "packages/css/src/compiler/classify.ts RegExp(`(^|[^-\\\\w])${escaped}([^-\\\\w]|$)`)":
    "an escaped literal word between two one-character guards; its input is a property's syntax from the generated tables",
  "packages/css/src/compiler/names.ts RegExp(`${HOLE}(\\\\d+)${HOLE}`)":
    "`HOLE` is the compiler's own marker character, so the digits sit between two literals",
  "packages/css/src/compiler/read.ts RegExp(`^\\\\s*${escaped}\\\\s*${HOLE}(\\\\d+)${HOLE}\\\\s*$`)":
    "anchored, with an escaped literal between each `\\\\s*`, so no two of them can take the same spaces",
  "packages/css/src/compiler/tooling.ts RegExp(block.wrap ? `(?<![\\\\w:$-])[\\\\w:$-]+=\\\\{${stands}\\\\}` : stands)":
    "an escaped placeholder this file emitted, after an attribute name matched from its first character only",
  "packages/css/src/compiler/tooling.ts RegExp(`:\\\\s*${MATCH}\\\\s*\\\\$\\\\([\\\\s\\\\S]*\\\\)\\\\s*$`)":
    "it starts only at `:` followed by the `match` keyword, and its input is one line of a block",
  "packages/css/src/compiler/tooling.ts RegExp(`^${MATCH}\\\\s*\\\\$\\\\(`)":
    "anchored at the `match` keyword, with one `\\\\s*` between literals",
  'packages/router/src/match.ts RegExp("^" + pattern.replace(/:\\w+/g, "([\\\\w-]+)") + "$")':
    "a route the app declared, with each `:param` a `[\\\\w-]+` between literal segments, anchored; its input is one URL path",
  'packages/router/src/match.ts RegExp(`^${parts.join("[\\\\w-]+")}$`)':
    "a route the app declared, its parts escaped and joined by `[\\\\w-]+`, anchored; its input is one URL path",
  "packages/css/src/compiler/rules/selectors.ts =\\s*(?:\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*'|[^\\s\"'\\]]+)\\s+([^\\s\\]]+)\\s*$":
    "its input is the text of ONE attribute selector, between `[` and `]`; two linear forms each changed what it reports (review rounds 1 and 2 of this gate)",
  "packages/check/src/analyze/directives.ts (?:\\/\\/|\\/\\*).*?ramonda-check-ignore\\b:?(.*)$":
    "it runs only on a line that holds `ramonda-check-ignore`, a comment somebody wrote to excuse a report; 125 ms at 20,000 `/`",
};

const selftest = process.env.SELFTEST;

/** Every `.ts`/`.tsx` under a directory, tests left out. */
function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["__tests__", "node_modules", "dist", "fixtures"].includes(entry.name)) continue;
      out.push(...sourceFiles(full));
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|spec)\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Every pattern in one file, with its line, as `{ source, flags }`.
 *
 * A `RegExp` built from a template is read too: each substitution that names a module constant
 * holding a string, or a template of them, is replaced by its text — `DIGITS`, `MATCH`, `HOLE`. One
 * that cannot be read that way (an escaped author's word, a route) is returned as `unread`, and must
 * be listed in `DECIDED` with the reason, so a pattern the gate cannot see is never passed in
 * silence (review round 1).
 */
function patternsIn(ts, file) {
  const text = readFileSync(file, "utf8");
  const tree = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const constants = new Map();
  for (const statement of tree.statements) {
    if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
    for (const one of statement.declarationList.declarations) {
      if (ts.isIdentifier(one.name) && one.initializer !== undefined) constants.set(one.name.text, one.initializer);
    }
  }
  const textOf = (node, depth = 0) => {
    if (depth > 10) return undefined;
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) node = node.expression;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) {
      let out = node.head.text;
      for (const span of node.templateSpans) {
        const part = textOf(span.expression, depth + 1);
        if (part === undefined) return undefined;
        out += part + span.literal.text;
      }
      return out;
    }
    if (ts.isIdentifier(node) && constants.has(node.text)) return textOf(constants.get(node.text), depth + 1);
    return undefined;
  };
  const found = [];
  const at = (node) => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const literal = node.text;
      const end = literal.lastIndexOf("/");
      found.push({ source: literal.slice(1, end), flags: literal.slice(end + 1), line: at(node) });
    } else if (
      (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "RegExp" &&
      node.arguments?.[0] !== undefined
    ) {
      const source = textOf(node.arguments[0]);
      const flags = node.arguments[1] === undefined ? "" : (textOf(node.arguments[1]) ?? "");
      if (source === undefined)
        found.push({ unread: true, source: node.arguments[0].getText(tree), flags, line: at(node) });
      else found.push({ source, flags, line: at(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/**
 * The characters an attack is built from: what the pattern names, and one of each class it uses.
 * Escapes are read as the character they stand for. Inside `[…]` every character is literal, so
 * `[(]` adds `(` (review round 1).
 */
function alphabet(source) {
  const chars = new Set();
  const classes = { d: "1", D: "a", w: "a", W: "!", s: " \t\u00a0\n", S: "a", b: "", B: "" };
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      const next = source[++i] ?? "";
      if (next in classes) for (const one of classes[next]) chars.add(one);
      else if (next === "n") chars.add("\n");
      else if (next === "t") chars.add("\t");
      else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 1, i + 5))) {
        chars.add(String.fromCharCode(Number.parseInt(source.slice(i + 1, i + 5), 16)));
        i += 4;
      } else if (next === "x" && /^[0-9a-fA-F]{2}$/.test(source.slice(i + 1, i + 3))) {
        chars.add(String.fromCharCode(Number.parseInt(source.slice(i + 1, i + 3), 16)));
        i += 2;
      } else if (/[^0-9a-zA-Z]/.test(next)) chars.add(next);
    } else if (inClass) {
      if (c === "]") inClass = false;
      else if (c !== "^" || source[i - 1] !== "[") chars.add(c);
    } else if (c === "[") {
      inClass = true;
    } else if (c === ".") {
      chars.add("a");
    } else if (!"()]{}|?*+^$".includes(c)) {
      chars.add(c);
    }
  }
  chars.add("a");
  chars.add(" ");
  return [...chars].filter((c) => c !== "");
}

/**
 * What an attack may start with, so it gets past a pattern's opening: nothing, a character nothing
 * expects (so a branch that matches at once at the start cannot end the test — `^\s+|\s+$`), and
 * every literal word the pattern holds (`url(`, `bold` in `^(?:bold|wavy)`), and each punctuation
 * character it names (review round 1).
 */
function prefixesOf(source) {
  const words = new Set();
  let word = "";
  let inClass = false;
  const end = () => {
    if (word.length >= 2) words.add(word);
    word = "";
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      const next = source[i + 1] ?? "";
      i++;
      if (!inClass && /[^0-9a-zA-Z]/.test(next) && !"?*+{".includes(source[i + 1] ?? "")) word += next;
      else end();
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      continue;
    }
    if (c === "[") {
      end();
      inClass = true;
      continue;
    }
    // A group's opening syntax is no text: `(?:`, `(?=`, `(?!`, `(?<=`, `(?<!`, `(?<name>` —
    // its `:` made `^(?:url)\(` try `:url(` and never get past the anchor (review round 3).
    if (c === "(" && source[i + 1] === "?") {
      end();
      const opener = /^\(\?(?::|=|!|<=|<!|<[A-Za-z_$][\w$]*>)/.exec(source.slice(i, i + 40));
      if (opener !== null) i += opener[0].length - 1;
      continue;
    }
    if ("()]{}|.^$".includes(c) || "?*+{".includes(source[i + 1] ?? "")) {
      end();
      if ("?*+".includes(c)) continue;
      continue;
    }
    if ("?*+".includes(c)) {
      end();
      continue;
    }
    word += c;
  }
  end();
  // And the literal text it opens with, read through its groups: `url(` in `^(?:url)\(` — the words
  // above stop at the `)` (review round 3).
  let opening = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "^" || c === ")") continue;
    if (c === "(") {
      const opener = /^\(\?(?::|=|!|<=|<!|<[A-Za-z_$][\w$]*>)/.exec(source.slice(i, i + 40));
      if (opener !== null) i += opener[0].length - 1;
      continue;
    }
    if ("?*+{".includes(source[i + (c === "\\" ? 2 : 1)] ?? "")) break;
    if (c === "\\") {
      const next = source[i + 1] ?? "";
      if (!/[^0-9a-zA-Z]/.test(next)) break;
      opening += next;
      i++;
      continue;
    }
    if ("[]|.$".includes(c)) break;
    opening += c;
  }

  // And each punctuation character it names, which may open it alone: `(` in `[(]\s*\s*\)`.
  const marks = alphabet(source)
    .filter((c) => /[^\w\s]/.test(c))
    .slice(0, 8);
  return [...new Set(["", "\u0007", opening, ...[...words].slice(0, 8), ...marks])];
}

/** The attacks for one pattern, each as the parts it is made of, for the report. */
function attacks(source) {
  const chars = alphabet(source);
  const prefixes = prefixesOf(source);
  const out = [];
  for (const prefix of prefixes) for (const unit of chars) out.push({ prefix, unit });
  // Pairs cost the square of the alphabet, so they are tried after the two plain openings only.
  const paired = chars.slice(0, 16);
  for (const prefix of prefixes.slice(0, 2)) {
    for (const a of paired) for (const b of paired) if (a < b) out.push({ prefix, unit: a + b });
  }
  return out;
}

/**
 * Times one pattern on every attack; the slowest, in ms, and the attack it took. A `g` pattern is
 * run to its last match, as `replace` and `matchAll` run it; any other, once, as `test` does.
 */
function timeOne({ source, flags }, tick = () => {}) {
  let pattern;
  try {
    pattern = new RegExp(source, flags.replace(/y/g, ""));
  } catch {
    return { ms: 0 };
  }
  const all = pattern.global;
  let worst = { ms: 0 };
  for (const { prefix, unit } of attacks(source)) {
    tick();
    const input = prefix + unit.repeat(Math.ceil(LENGTH / unit.length)) + "\u0007";
    const start = performance.now();
    if (all) {
      pattern.lastIndex = 0;
      input.replace(pattern, "");
    } else {
      pattern.test(input);
    }
    const ms = performance.now() - start;
    if (ms > worst.ms) worst = { ms, attack: `${JSON.stringify(prefix)} + ${JSON.stringify(unit)} repeated` };
    if (ms > LIMIT_MS) break;
  }
  return worst;
}

if (!isMainThread) {
  for (const [index, one] of workerData.patterns.entries()) {
    parentPort.postMessage({ index, started: true });
    // A beat per attack, so the watchdog times ONE match, not the sum of a pattern's thousand
    // (review round 3): a linear pattern with a large alphabet took over 3 s in total.
    parentPort.postMessage({ index, ...timeOne(one, () => parentPort.postMessage({ index, started: true })) });
  }
  parentPort.postMessage({ done: true });
} else {
  main();
}

/** Runs the patterns in a worker from `from`, killing it when one match does not come back. */
function runFrom(patterns, from, results) {
  return new Promise((done) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { patterns: patterns.slice(from) } });
    let current = from;
    let timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        results[current] = { ms: Number.POSITIVE_INFINITY, attack: `no answer in ${STUCK_MS} ms` };
        worker.terminate().then(() => done(current + 1));
      }, STUCK_MS);
    };
    arm();
    worker.on("message", (message) => {
      if (message.done) {
        clearTimeout(timer);
        worker.terminate().then(() => done(patterns.length));
        return;
      }
      current = from + message.index;
      if (message.started) arm();
      else results[current] = message;
    });
  });
}

async function main() {
  const ts = createRequire(join(root, "packages", "check", "package.json"))("typescript");
  const patterns = [];
  const packages = join(root, "packages");
  for (const name of readdirSync(packages)) {
    const src = join(packages, name, "src");
    if (!existsSync(src)) continue;
    for (const file of sourceFiles(src)) {
      for (const one of patternsIn(ts, file)) patterns.push({ ...one, file: relative(root, file) });
    }
  }
  if (selftest === "planted") {
    patterns.push({ source: "(a+)+$", flags: "", line: 1, file: "planted/exponential.ts" });
    patterns.push({ source: "\\d+\\.?\\d*x", flags: "", line: 2, file: "planted/quadratic.ts" });
    // The three shapes round 1 of its review got past it: a branch that matches at once at the
    // start, an opening group, and a character named only inside a class.
    patterns.push({ source: "^\\s+|\\s+$", flags: "", line: 3, file: "planted/trim.ts" });
    patterns.push({ source: "^(?:bold|wavy)\\s+\\s+x", flags: "", line: 4, file: "planted/group.ts" });
    patterns.push({ source: "[(]\\s*\\s*\\)", flags: "", line: 5, file: "planted/class.ts" });
    patterns.push({ source: "^(?:url)\\(\\s*\\s*x", flags: "", line: 6, file: "planted/opener.ts" });
  }

  const started = performance.now();
  const results = [];
  let from = 0;
  while (from < patterns.length) from = await runFrom(patterns, from, results);

  const slow = [];
  const unread = [];
  const decidedSeen = new Set();
  for (const [index, one] of patterns.entries()) {
    const key = `${one.file} ${one.source}`;
    const result = results[index] ?? { ms: 0 };
    if (one.unread) {
      const unreadKey = `${one.file} RegExp(${one.source})`;
      if (DECIDED[unreadKey] !== undefined) decidedSeen.add(unreadKey);
      else unread.push(one);
      continue;
    }
    if (DECIDED[key] !== undefined) {
      decidedSeen.add(key);
      continue;
    }
    if (result.ms > LIMIT_MS) slow.push({ ...one, ...result });
  }
  const stale = Object.keys(DECIDED).filter((key) => !decidedSeen.has(key));

  if (selftest === "planted") {
    const planted = slow.filter((one) => one.file.startsWith("planted/"));
    if (planted.length === 6) caughtIt("regex-time", selftest, planted, (one) => `${one.file} /${one.source}/`);
    console.error(`[regex-time] SELFTEST=planted caught ${planted.length} of the 6 planted patterns.`);
    process.exit(1);
  }

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (slow.length > 0 || stale.length > 0 || unread.length > 0) {
    for (const one of unread) {
      console.error(
        `[regex-time] ${one.file}:${one.line} RegExp(${one.source}) — its source is not text this check can read. List it in DECIDED as "${one.file} RegExp(${one.source})", with why its input is never long.`,
      );
    }
    for (const one of slow) {
      const ms = Number.isFinite(one.ms) ? `${one.ms.toFixed(0)} ms` : "never answered";
      console.error(
        `[regex-time] ${one.file}:${one.line} /${one.source}/${one.flags} — ${ms} on ${one.attack}, ${LENGTH} chars`,
      );
    }
    for (const key of stale) console.error(`[regex-time] stale DECIDED entry, no such pattern now: ${key}`);
    console.error(
      `\n[regex-time] ${slow.length} pattern(s) slower than ${LIMIT_MS} ms on a long input. Rewrite it so no two parts can match the same characters — the audit's fixes are in linearTime.test.ts — or, if its input is never long, add it to DECIDED with the reason.`,
    );
    process.exit(1);
  }
  console.log(
    `[regex-time] ${patterns.length} patterns, none slower than ${LIMIT_MS} ms on a long input (${seconds} s).`,
  );
}

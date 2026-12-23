import { readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { type Named, namesIn } from "./codegen";
import { type Config, ConfigError, declaredGroups } from "./config";
import type { Kind } from "./declared";

/**
 * The kinds whose every value another kind also accepts, so an app's token of the narrower one meets
 * a need of the wider. A package that reads `$space.gap` where a `<length-percentage>` goes is right
 * with an app's `<length>` there, and refusing it left no way to say so but to widen the app's.
 */
const ACCEPTS: Partial<Record<Kind, readonly Kind[]>> = {
  "length-percentage": ["length", "percentage"],
  number: ["integer"],
  "transform-list": ["transform-function"],
  // CSS's `<image>` grammar starts with `<url>` (review round 2).
  image: ["url"],
};

function meets(needed: Kind, declared: Kind): boolean {
  return needed === declared || needed === "any" || (ACCEPTS[needed]?.includes(declared) ?? false);
}

/** `an angle`, `a color`: the kind as the message says it. */
function article(kind: Kind): string {
  // "a url": the sound, not the letter.
  return `${/^[aeio]/.test(kind) ? "an" : "a"} ${kind}`;
}

/** The group and the rest of a path: `color.primary.main` → `$color`, `primary.main`. */
function split(path: string): { group: string; rest: readonly string[] } {
  const [group = "", ...rest] = path.split(".");
  return { group: `$${group}`, rest };
}

/**
 * The line an app adds: `$color: kind("color", { …, primary: { main: "…" } })`.
 *
 * Into the group the app already has, when it has one: a second `$space` key REPLACES the first, so
 * advice to write one lost every token the app had there. A token of another kind goes in as its own
 * `kind( … )` inside the group, which a group allows (review round 3).
 */
function lineToAdd(one: Named, groupKind: Kind | "mixed" | undefined): string {
  const { group, rest } = split(one.path);
  const own = groupKind !== undefined && groupKind !== one.kind;
  const name = (part: string) => (/^[A-Za-z_$][\w$]*$/.test(part) ? part : JSON.stringify(part));
  const leaf = own ? `kind(${JSON.stringify(one.kind)}, "…")` : '"…"';
  const nested = rest.reduceRight<string>((inner, part) => `{ …, ${name(part)}: ${inner} }`, leaf);
  // A group of mixed kinds: its own `kind( … )` is not restated, since the first token's kind may be a
  // nested one, and rewriting the group with it re-kinded every plain token (review round 4).
  if (groupKind === "mixed") return `inside ${group}'s kind( … ): ${nested}`;
  return `${group}: kind(${JSON.stringify(groupKind ?? one.kind)}, ${nested})`;
}

/**
 * What a package is called in a message: its `package.json` name, or its folder's when it has none.
 *
 * Read once per config: the proof runs per file in a build, and a folder's `package.json` does not
 * move while one runs.
 */
const names = new Map<string, string>();
export function packageNameFor(config: string): string {
  const known = names.get(config);
  if (known !== undefined) return known;
  let name = basename(dirname(config));
  try {
    const read = JSON.parse(readFileSync(join(dirname(config), "package.json"), "utf8")) as { name?: unknown };
    if (typeof read.name === "string" && read.name !== "") name = read.name;
  } catch {
    // No `package.json`, or one that does not parse: the folder's name says which package it is.
  }
  names.set(config, name);
  return name;
}

/**
 * Every need a package's config states that the app's config does not meet — one sentence each.
 *
 * Rule 2 of DESIGN.md "A block in a package": a package says which tokens it reads and of what kind,
 * and only the app knows their values. A need the app does not declare compiles to a `var()` nothing
 * sets, and the page renders unstyled with nothing said. So every need is proved where the app is
 * checked — `ramonda-css` and both build plugins — and each of them asks HERE, so they cannot give
 * two answers about one package.
 *
 * **Whose app.** A build proves against the config where the bundler runs. The check proves against
 * the tsconfig's own config, when it is an app's, and every package its program takes styles from —
 * one the tsconfig names directly included, since naming it makes it this project's. A tsconfig with
 * no config above it has no app, and proves nothing: a solution-style root, whose apps are checked by
 * their own tsconfigs. Each build still proves, so neither gap lets a page ship (review round 2).
 *
 * A root tsconfig covering SEVERAL apps, beside a root config that is no one app's, proves every
 * package against that root config — there is no one app to prove against, and the two shapes cannot
 * be told apart from the files (review rounds 4–6). Loud, not silent, and the message says to run from
 * the app's folder; the per-app tsconfig and the app's build prove it right.
 *
 * Every need, not only the ones a block reads: a need is the package's promise about what it reads,
 * and a need nothing reads yet is one a later change starts reading without the app being asked again.
 */
export function unmetNeeds(pkg: Config, pkgConfig: string, app: Config, appConfig: string): readonly string[] {
  const needed = pkg.needs === undefined ? [] : namesIn(pkg.needs);
  if (needed.length === 0) return [];
  const groups = app.needs === undefined ? declaredGroups(app) : undefined;
  const declared = new Map((groups === undefined ? [] : namesIn(groups)).map((one) => [one.path, one]));
  const who = packageNameFor(pkgConfig);
  /** The one kind every token of the app's group has, `"mixed"`, or nothing when it has no such group. */
  const groupKindOf = (one: Named): Kind | "mixed" | undefined => {
    const group = split(one.path).group;
    const kinds = new Set([...declared].filter(([path]) => split(path).group === group).map(([, each]) => each.kind));
    return kinds.size === 0 ? undefined : kinds.size === 1 ? [...kinds][0] : "mixed";
  };
  const where = relative(process.cwd(), appConfig) || appConfig;
  /**
   * The nearest config IS the app, as the sheet lookup has it. One with no tokens at all meets no need,
   * and may be a config shared above the apps rather than an app's: one sentence, saying both. Skipped
   * as "shared", a page shipped with every need unset behind a warning (review rounds 4 and 5).
   */
  if (declared.size === 0) {
    return [
      `${where} declares no tokens, and ${who} needs ${needed.length}: ${needed.map((one) => `$${one.path}`).join(", ")}. ` +
        "Declare them there. If it is not the app's config, run from the app's folder.",
    ];
  }
  const unmet: string[] = [];
  for (const one of needed) {
    const token = `$${one.path}`;
    const found = declared.get(one.path);
    if (found !== undefined) {
      if (!meets(one.kind, found.kind)) {
        unmet.push(
          `${who} needs ${token} as ${article(one.kind)}, and ${where} declares it as ${article(found.kind)}. ` +
            `Declare it as ${article(one.kind)} there — ${lineToAdd(one, groupKindOf(one))} — or change the need in ${pkgConfig}.`,
        );
      }
      continue;
    }
    // A group where a token is needed, or the other way round: adding the line would not be enough.
    const under = [...declared.keys()].some((path) => path.startsWith(`${one.path}.`));
    const above = one.path
      .split(".")
      .slice(0, -1)
      .map((_, index, parts) => parts.slice(0, index + 1).join("."))
      .find((path) => declared.has(path));
    if (under || above !== undefined) {
      unmet.push(
        `${who} needs ${token} (${article(one.kind)}), and ${where} declares ` +
          (under ? `${token} as a group of tokens` : `$${above} as one token`) +
          `, so the name reads no token. Declare ${token} as ${article(one.kind)} there, or change the need in ${pkgConfig}.`,
      );
      continue;
    }
    unmet.push(
      `${who} needs ${token} (${article(one.kind)}), and ${where} declares no ${token}.\n  Add it: ${lineToAdd(one, groupKindOf(one))}`,
    );
  }
  return unmet;
}

/**
 * The same, for a build: an unmet need stops it, since every rule is an error and a page with a token
 * nothing sets passed every other gate. Proved once per pair of configs — a build asks per file, and
 * a config object is new whenever it is read again, so a changed config is proved again.
 */
const proved = new WeakMap<Config, WeakSet<Config>>();
export function proveNeeds(pkg: Config, pkgConfig: string, app: Config, appConfig: string): void {
  if (proved.get(app)?.has(pkg) === true) return;
  const unmet = unmetNeeds(pkg, pkgConfig, app, appConfig);
  if (unmet.length > 0) throw new ConfigError(unmet.join("\n\n"));
  const set = proved.get(app) ?? new WeakSet<Config>();
  set.add(pkg);
  proved.set(app, set);
}

/**
 * A file that imports a generated module — `../css-system`, `./css-system/index` — by its folder's
 * name. A project whose `outDir` names another folder, read from plain `.ts`, is not matched: a missing
 * module there is still the compiler's `TS2307`, without this check's advice (review round 18, a
 * boundary rather than a fault).
 */
/** Every module specifier a file names — `from`, `import`, `import(`, `require(` — and nothing else. */
// `\s*(?:\(\s*)?` and not `\s*\(?\s*`: with no `(`, two `\s*` split a run of spaces every way, 624 ms
// on 20,000 (check-regex-time.mjs).
const SPECIFIER = /(?:\bfrom|\bimport|\brequire)\s*(?:\(\s*)?["']([^"'\n]+)["']/g;

/**
 * Whether a file imports the generated module in `folder` — an absolute path — so its package is
 * proved. Asked by the check and both builds alike.
 *
 * Each RELATIVE specifier is resolved from the file and compared with the folder, as the module
 * resolver would: matching the folder's NAME in the text was patched three rounds running and still
 * took `./theme` beside a `src/theme` outDir for it, and missed `outDir: "."` entirely (review rounds
 * 3–7). A bare specifier is never the generated module: codegen writes it beside the config, read by
 * a relative path — the only spelling the docs and the templates teach. An alias, `#css-system` or a
 * tsconfig `paths` entry, is not followed: resolving it is the program's resolver, which a build does
 * not have per file, so a package read that way is not proved by it (review round 8, a boundary). And
 * a package reached through its BUILT output imports its compiled copy (`dist/css-system`), which is
 * not the folder codegen writes: a built package is step 5's, which reads its needs from a file the
 * build writes (review round 9, a boundary).
 */
export function readsGenerated(text: string, file: string, folder: string): boolean {
  const from = dirname(file);
  for (const [, specifier] of text.matchAll(SPECIFIER)) {
    if (specifier === undefined || !specifier.startsWith(".")) continue;
    const target = resolve(from, specifier);
    if (target === folder || target.replace(/[\\/]index(?:\.[cm]?[jt]sx?)?$/, "") === folder) return true;
  }
  return false;
}

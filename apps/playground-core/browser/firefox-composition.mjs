/**
 * A word typed through an input method in Firefox, against the built playground.
 *
 * `fields.spec.ts` asks this of Chromium through the DevTools protocol's IME. Playwright cannot
 * compose in Firefox, so this drives Firefox's own `TextInputProcessor` — the API Mozilla's tests
 * use to type through an input method — over Marionette, from privileged code. The composition goes
 * through the same path a real input method does: measured, Firefox then sends `compositionend` and
 * an ordinary `input` with the word, which the field recognises as the word it already handed over.
 *
 * It is Playwright's own Firefox: `pnpm exec playwright install firefox` installs it. It runs against
 * `dist`, like the spec: build first.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firefox } from "@playwright/test";

const PREVIEW = 4174;

/**
 * An address and not `localhost`, which is two of them: the preview then listens on `[::1]` alone, and a
 * Firefox that does not use IPv6 is refused — measured with `network.dns.disableIPv6`.
 */
const HOST = "127.0.0.1";

/**
 * What each handler must have taken: a handler that waits for the finished word, the word once; one
 * that reads every input, each step — and Firefox's own `input` after the end, recognised as the word
 * the field already shows, adds nothing to either.
 */
const EXPECTED = {
  skips: '["日本"]',
  takes: '["n","に","日本"]',
  "skips-input": '["日本"]',
  "takes-input": '["n","に","日本"]',
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long one Marionette reply may take before the run fails rather than hangs. */
const REPLY = 30_000;

/** `promise`, or a failure naming `what` once `ms` have passed. */
const within = (promise, ms, what) =>
  Promise.race([
    promise,
    new Promise((_, fail) => setTimeout(() => fail(new Error(`${what}: no answer in ${ms} ms`)), ms).unref()),
  ]);

/**
 * Marionette speaks `length:json`; a command is `[0, id, name, params]`, a reply `[1, id, error, result]`.
 *
 * Replies are matched to commands by their id, not by order: a command that timed out and answers
 * later must not hand its reply to the one after it. The first message, the greeting, is not a reply.
 */
function marionette(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(port, "127.0.0.1");
    let buffer = Buffer.alloc(0);
    let greeted = false;
    const waiting = new Map();
    let id = 0;
    const session = {
      send(name, params = {}) {
        const mine = ++id;
        const data = Buffer.from(JSON.stringify([0, mine, name, params]));
        socket.write(`${data.length}:`);
        socket.write(data);
        const reply = new Promise((done, fail) =>
          waiting.set(mine, ([, , error, result]) =>
            error ? fail(new Error(`${name}: ${error.message}`)) : done(result),
          ),
        );
        return within(reply, REPLY, name).finally(() => waiting.delete(mine));
      },
      close: () => socket.destroy(),
    };
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const colon = buffer.indexOf(":");
        if (colon < 0) return;
        const length = Number(buffer.subarray(0, colon).toString());
        if (buffer.length < colon + 1 + length) return;
        const message = JSON.parse(buffer.subarray(colon + 1, colon + 1 + length).toString());
        buffer = buffer.subarray(colon + 1 + length);
        if (!greeted) {
          greeted = true;
          resolve(session);
        } else if (Array.isArray(message)) {
          waiting.get(message[1])?.(message);
        }
      }
    });
    socket.on("error", (error) => {
      socket.destroy();
      reject(error);
    });
  });
}

/**
 * Connects, within one deadline for the whole of it. Firefox takes a moment to open the port, so a
 * refused connection is tried again; a connection that opens and never greets is given up on, and
 * its socket closed, when the deadline passes — not retried for another full wait each time.
 */
async function connect() {
  const deadline = Date.now() + REPLY;
  while (Date.now() < deadline) {
    // The port this Firefox chose — `marionette.port` 0 — as it writes it into its profile: a fixed port
    // could greet another Firefox that holds it, and drive and quit that one.
    const file = join(profile, "MarionetteActivePort");
    const port = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : undefined;
    if (port === undefined || !Number.isInteger(port) || port === 0) {
      await wait(200);
      continue;
    }
    const attempt = marionette(port);
    try {
      return await within(attempt, Math.max(deadline - Date.now(), 1), "Marionette's greeting");
    } catch (error) {
      attempt.then((late) => late.close()).catch(() => {});
      if (/no answer/.test(error.message)) throw error;
      await wait(200);
    }
  }
  throw new Error("Firefox never opened Marionette");
}

/** Types 日本 into the focused field the way a Japanese input method does: `n`, `に`, then the word. */
const COMPOSE = `
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  if (!tip.beginInputTransactionForTests(win)) throw new Error("no input transaction");
  for (const text of ["n", "に", "日本"]) {
    tip.setPendingCompositionString(text);
    tip.appendClauseToPendingComposition(text.length, tip.ATTR_RAW_CLAUSE);
    tip.flushPendingComposition();
  }
  tip.commitComposition();
`;

// Each in a process group of its own, and the GROUP is stopped: `pnpm exec` leaves `vite` running as a
// child when only `pnpm` is killed — measured, the preview kept its port after the first version.
//
// `--bypass-lock`: Vite refuses a second preview of one project while the first one's process exists.
// Playwright kills the Chromium suite's preview, and in a container that reaps nothing the killed
// process stays as a zombie, which Vite counts as running. `--strictPort` still guards the port.
const preview = spawn(
  "pnpm",
  ["exec", "vite", "preview", "--host", HOST, "--port", String(PREVIEW), "--strictPort", "--bypass-lock"],
  {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  },
);
// Kept, and printed only when the run fails: "cannot connect" alone does not say whether it ever listened.
let previewSaid = "";
for (const stream of [preview.stdout, preview.stderr])
  stream.on("data", (chunk) => {
    previewSaid += chunk;
  });
const profile = mkdtempSync(join(tmpdir(), "ramonda-firefox-"));
writeFileSync(join(profile, "user.js"), `user_pref("marionette.port", 0);\n`);
const browser = spawn(
  firefox.executablePath(),
  ["--marionette", "--headless", "--no-remote", "--profile", profile],
  // `COMPOSE` runs as privileged code, which Firefox gives only when asked. Firefox 162 asks for it in
  // the environment and no longer reads `-remote-allow-system-access`, measured.
  { stdio: "ignore", detached: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" } },
);
/** Stops a process group, and resolves once its leader has exited — or after five seconds. */
const stop = (child) =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const timer = setTimeout(resolve, 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });

/** Both processes, stopped and the profile removed — on the way out, and on a Ctrl-C or a `timeout`. */
let cleaned;
const cleanUp = async (session) => {
  cleaned ??= (async () => {
    await session?.send("Marionette:Quit", { flags: ["eForceQuit"] }).catch(() => {});
    session?.close();
    // Firefox writes to its profile until it has exited, so the profile goes after it.
    await stop(browser);
    await stop(preview);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch (error) {
      console.warn(`left the profile at ${profile}: ${error.message}`);
    }
  })();
  return cleaned;
};
let failed = false;
let session;
// A process that cannot start — Firefox not installed — is an `error` and no exit: the other one is
// stopped, rather than left holding its port.
for (const [child, what] of [
  [preview, "vite preview"],
  [browser, "Firefox"],
]) {
  child.once("error", (error) => {
    console.error(`${what} could not start: ${error.message}`);
    cleanUp(session).then(() => process.exit(1));
  });
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    console.error(`stopped by ${signal}`);
    cleanUp(session).then(() => process.exit(1));
  });
}
try {
  session = await connect();
  await session.send("WebDriver:NewSession", { capabilities: {} });
  for (const [id, expected] of Object.entries(EXPECTED)) {
    await session.send("Marionette:SetContext", { value: "content" });
    // The preview may not be listening yet: a refused page is tried again, a command that never
    // answers is not.
    for (let attempt = 0; ; attempt++) {
      try {
        await session.send("WebDriver:Navigate", { url: `http://${HOST}:${PREVIEW}/fields` });
        // `--strictPort` makes a preview whose port is taken exit: a page served then is another
        // process's — one left from an earlier run, serving an older build.
        if (preview.exitCode !== null) throw new Error(`vite preview exited (${preview.exitCode})`);
        break;
      } catch (error) {
        if (attempt > 50 || preview.exitCode !== null || /no answer/.test(error.message)) throw error;
        await wait(200);
      }
    }
    // What the browser sends the field, recorded before anything of the page hears it: Firefox's own
    // `input` after the word is what this script is here for, and a run without it proves nothing.
    await session.send("WebDriver:ExecuteScript", {
      script: `
        const field = document.getElementById("${id}");
        window.sent = [];
        field.addEventListener("input", (event) => window.sent.push(event.isComposing ? "composing" : "input"), true);
        field.addEventListener("compositionend", () => window.sent.push("end"), true);
        field.focus();
      `,
      args: [],
    });
    await session.send("Marionette:SetContext", { value: "chrome" });
    await session.send("WebDriver:ExecuteScript", { script: COMPOSE, args: [] });
    await session.send("Marionette:SetContext", { value: "content" });
    // Read until the answer is in, rather than after a fixed pause a loaded runner may outlast: the
    // readout is a render after the composition.
    const read = async () =>
      (
        await session.send("WebDriver:ExecuteScript", {
          script: `return [document.getElementById("${id}").value, document.getElementById("${id}-taken").textContent];`,
          args: [],
        })
      ).value;
    let field = "";
    let taken = "";
    for (let attempt = 0; attempt < 50; attempt++) {
      [field, taken] = await read();
      if (field === "日本" && taken === expected) break;
      await wait(200);
    }
    // And again once nothing more has come: a word handed over twice, the second time late, must not
    // pass on the first reading that looked right.
    await wait(500);
    [field, taken] = await read();
    const sent = (await session.send("WebDriver:ExecuteScript", { script: "return window.sent;", args: [] })).value;
    const trailing = sent.lastIndexOf("input") > sent.lastIndexOf("end") && sent.includes("end");
    if (!trailing) console.log(`  firefox sent no input after the word: ${JSON.stringify(sent)}`);
    const right = field === "日本" && taken === expected && trailing;
    if (!right) failed = true;
    console.log(
      `${right ? "✓" : "✘"} firefox › ${id}: field ${JSON.stringify(field)}, taken ${taken}${right ? "" : ` — expected ${expected}`}`,
    );
  }
} catch (error) {
  failed = true;
  console.error(error);
  console.error(
    `vite preview, ${preview.exitCode === null ? "still running" : `exited ${preview.exitCode}`}, said:\n${previewSaid}`,
  );
} finally {
  await cleanUp(session);
}
process.exit(failed ? 1 : 0);

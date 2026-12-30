/**
 * The split `test` jobs must together run every test task, and neither may run one twice.
 *
 *     node scripts/check-test-jobs.mjs
 *
 * ## The fault this exists for, and it has already happened here
 *
 * `test` used to be one job. It was split so the two halves get a runner each — measured, the single
 * job saturates all four of a runner's cores, so more cores is the only thing that shortens it.
 *
 * **The last time a task was split off in this repository it silently dropped three of them.** The
 * `coverage` task ran 18 where `test` ran 21, because `create-ramonda`, `@ramonda/docs` and
 * `@ramonda/playground-ssr` have nothing to instrument and so had no `coverage` script. Under that
 * gate the SSR smoke test — the one that caught the open-in-editor regression — did not run at all,
 * and nothing said so. `.github/workflows/README.md` tells that story under *Coverage*.
 *
 * A filter pair is the same shape of mistake waiting to happen: edit one side, forget the other, and
 * a package's tests stop running while both jobs stay green. Nothing else would notice, because a
 * task that is never scheduled reports nothing.
 *
 * ## What it asks
 *
 * The filters are read out of `checks.yml` rather than repeated here — a copy would be the second
 * place to edit, which is the fault itself. Then it asks turbo, which is the only thing that knows
 * what a filter expands to, and compares the two halves against the whole:
 *
 * - every task appears in exactly one half
 * - together they are the unfiltered set, with nothing missing and nothing extra
 *
 * Asked once per Node the suite runs on: `.nvmrc`'s, and the oldest the packages allow. Each is split
 * the same way, and a package missing from one of them is as silent as from the other.
 *
 * `--dry-run` so it schedules nothing and costs a second.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = join(root, ".github", "workflows", "checks.yml");

/** The Nodes the whole suite runs on, as a job's `node-version` says it; none is `.nvmrc`'s. */
const NODES = [".nvmrc", "24"];

/** The commands, not the prose about them: a comment saying `--shard=…/N` is not a spelling. */
function withoutComments(text) {
  return text
    .split("\n")
    .map((line) => (/^\s*#/.test(line) ? "" : line))
    .join("\n");
}

/** Every job, as its id and the lines under it. Deliberately a text scan, for the reason below. */
function jobsOf(text) {
  return [...withoutComments(text).matchAll(/^ {2}([\w-]+):\n((?:(?: {4}.*)?\n)*)/gm)].map((one) => ({
    id: one[1],
    body: one[2],
  }));
}

/**
 * Every `turbo run test --filter=…` a job on this Node runs, in file order.
 *
 * Deliberately a text scan rather than a YAML parse: what is being checked is the command line a
 * runner will execute, and a parse would have to reassemble it anyway. A `--filter` that moved into
 * a variable or a matrix would not be found — and would fail the count below, which is the right
 * way to find out.
 */
function filtersOn(node) {
  return jobsOf(readFileSync(workflow, "utf8"))
    .filter((job) => (/node-version:\s*["']?([^"'\s]+)/.exec(job.body)?.[1] ?? ".nvmrc") === node)
    .flatMap((job) => [...job.body.matchAll(/turbo run (?:build )?test\s+--filter=(\S+)/g)])
    .map((one) => one[1].replace(/^['"]|['"]$/g, ""));
}

/** What turbo says a filter expands to. The only authority on that, so it is the one asked. */
function tasksFor(filter) {
  const args = ["turbo", "run", "test", "--dry-run=json"];
  if (filter !== undefined) args.push(`--filter=${filter}`);
  const out = execFileSync("npx", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return new Set(
    JSON.parse(out)
      .tasks.filter((one) => one.task === "test")
      .map((one) => one.taskId),
  );
}

/**
 * A sharded test run must list every shard, once: `shard: [1, 2, 3, 4]` beside `--shard=…/4`.
 *
 * The same fault as a filter pair, one level down. Each shard runs `1/N` of the files, so a list one
 * short drops a quarter of them, and every job that runs is green — vitest has no way to know a
 * sibling shard was never scheduled. Read from the text, as the filters are; a shard count that is
 * not a literal is not found, and that is refused too.
 *
 * Returns what is wrong, or nothing. `SELFTEST=shards`, `=skipped` and `=spelling` each plant one fault
 * and expect it refused.
 */
/**
 * The job ids a job's `needs` names, in each of YAML's three spellings — `needs: a`, `needs: [a, b]`,
 * and a block list of `- a` lines — compared whole, so `test-css-shard-extra` is not `test-css-shard`.
 */
function needsOf(body) {
  const flow = /^ {4}needs:[ \t]*\[([^\]]*)\]/m.exec(body);
  if (flow !== null) return flow[1].split(",").map((each) => each.trim().replace(/^['"]|['"]$/g, ""));
  const scalar = /^ {4}needs:[ \t]*([\w-]+)[ \t]*$/m.exec(body);
  if (scalar !== null) return [scalar[1]];
  const block = /^ {4}needs:[ \t]*\n((?: {6}- .*\n)+)/m.exec(body);
  if (block !== null) return [...block[1].matchAll(/- [ \t]*['"]?([\w-]+)/g)].map((one) => one[1]);
  return [];
}

const SHARD = /--shard=\$\{\{\s*matrix\.shard\s*\}\}\/(\S+)/;

function shardFault(workflowText) {
  const text = withoutComments(workflowText);
  // Every `--shard` in the file, in the ONE spelling the rest of this reads. Any other — a space,
  // another matrix name — would otherwise switch the whole guard off, and a short list with it (round 3).
  const written = [...text.matchAll(/--shard(?:[=\s]+(?:\$\{\{[^}]*\}\}|[^\s/]+)(?:\/\S*)?)?/g)].map((one) => one[0]);
  const odd = written.filter((one) => !SHARD.test(one));
  if (odd.length > 0)
    return `\`${odd[0]}\` is not written \`--shard=\${{ matrix.shard }}/N\`, the one spelling this check reads`;

  // A shard matrix whose count this cannot read — moved into a script, or an env var — is refused,
  // not passed: the list could be one short and nothing here would say so (round 5).
  const jobs = jobsOf(workflowText);
  const sharded = jobs.filter((job) => /--shard|\bmatrix\.shard\b|^\s*shard:/m.test(job.body));
  for (const job of sharded) {
    const fault = shardedJobFault(job, jobs);
    if (fault !== undefined) return `\`${job.id}\`: ${fault}`;
  }
  return undefined;
}

/** What is wrong with one sharded job, or nothing. */
function shardedJobFault(sharded, jobs) {
  const counts = [...sharded.body.matchAll(new RegExp(SHARD, "g"))].map((one) => one[1]);
  const lists = [...sharded.body.matchAll(/^\s*shard:\s*\[([^\]]*)\]/gm)].map((one) =>
    one[1].split(",").map((each) => each.trim()),
  );
  if (counts.length !== 1 || lists.length !== 1) {
    return `expected one \`--shard=\${{ matrix.shard }}/N\` and one \`shard: [...]\` list, found ${counts.length} and ${lists.length}`;
  }
  // The job that joins the shards must run when one fails, and fail then: a job skipped because a
  // shard it needs failed SATISFIES a required status check, so a red shard could merge (round 1).
  const joining = jobs.filter((job) => needsOf(job.body).includes(sharded.id));
  if (joining.length === 0) return "no job joins the shards";
  for (const job of joining) {
    if (!/^ {4}if:\s*always\(\)/m.test(job.body) || !job.body.includes(`needs.${sharded.id}.result != 'success'`)) {
      return `\`${job.id}\` needs the shards but does not run with \`if: always()\` and fail on \`needs.${sharded.id}.result != 'success'\` — a failed shard would skip it, and a skipped job passes a required check`;
    }
  }
  const count = Number(counts[0]);
  if (!Number.isInteger(count) || count < 2) return `the shard count \`${counts[0]}\` is not a whole number of shards`;
  const expected = Array.from({ length: count }, (_, index) => String(index + 1));
  if (lists[0].join(",") !== expected.join(",")) {
    return `\`--shard=…/${count}\` needs \`shard: [${expected.join(", ")}]\`, and the matrix lists [${lists[0].join(", ")}]`;
  }
  // Shards that write a report are counted by the joining job; its N is a second copy of this one (round 5).
  if (!sharded.body.includes("--reporter=blob")) return undefined;
  const counted = joining.find(
    (job) => job.body.includes(`'blob-*-${count}.json'`) && job.body.includes(`-ne ${count} `),
  );
  if (counted === undefined) {
    return `the job that joins the shards must count \`blob-*-${count}.json\` and refuse fewer than ${count} (\`-ne ${count}\`)`;
  }
  return undefined;
}

/**
 * The faults `SELFTEST` plants, each at every place it can be made: one sharded job left unread would
 * otherwise hide behind the other's refusal.
 */
const PLANTS = {
  spelling: { what: "`--shard` with a space", at: /--shard=(?=\$\{\{ matrix\.shard)/g, to: () => "--shard " },
  skipped: {
    what: "a joining job without `if: always()`",
    at: /(?<=^ {4}needs: \[.*css-shard\]\n(?: {4}#.*\n)*) {4}if: always\(\)\n/gm,
    to: () => "",
  },
  shards: { what: "a matrix one shard short", at: /(?<=^\s*shard: \[.*), \d+(?=\])/gm, to: () => "" },
};

const plant = PLANTS[process.env.SELFTEST];
if (plant !== undefined) {
  const text = readFileSync(workflow, "utf8");
  const places = [...text.matchAll(plant.at)];
  const refusals = places.map((one) =>
    shardFault(text.slice(0, one.index) + plant.to() + text.slice(one.index + one[0].length)),
  );
  if (places.length !== NODES.length || refusals.includes(undefined)) {
    console.error(
      `[test-jobs] SELFTEST=${process.env.SELFTEST}: ${plant.what} was refused at ` +
        `${refusals.filter(Boolean).length} of ${places.length} places, and this expects ${NODES.length} of ${NODES.length}.`,
    );
    process.exit(1);
  }
  for (const one of refusals) console.log(`[test-jobs] SELFTEST=${process.env.SELFTEST}: refused — ${one}`);
  process.exit(0);
}

const shards = shardFault(readFileSync(workflow, "utf8"));
if (shards !== undefined) {
  console.error(`\n[test-jobs] The sharded test job does not run every shard: ${shards}.\n`);
  process.exit(1);
}

const whole = tasksFor(undefined);
/**
 * There has to BE something to schedule, or every comparison below is between empty sets.
 *
 * `missing`, `twice` and `extra` are all differences, and three empty differences read as success:
 * this printed *0 + 0 = 0 test tasks, each run by exactly one job* and exited 0 in a repository
 * running no tests at all. A `test` task dropped from `turbo.json`, a workspace glob that stops
 * matching, a turbo that fails soft — each leaves CI running nothing with this saying it is fine,
 * which is the sentence this file exists to make impossible.
 */
if (whole.size === 0) {
  console.error(`\n[test-jobs] turbo schedules no \`test\` task at all, so there is nothing to run.\n`);
  process.exit(1);
}

for (const node of NODES) {
  const filters = filtersOn(node);
  if (filters.length !== 2) {
    console.error(
      `\n[test-jobs] Found ${filters.length} \`turbo run test --filter=…\` command(s) for Node ${node} in ` +
        `checks.yml, and this expects exactly 2.\n\n` +
        `        The suite is split in two so each half gets a runner. If that changed, change this\n` +
        `        check with it — a partition of three halves is fine, a partition nobody verifies is not.\n`,
    );
    process.exit(1);
  }
  const halves = filters.map((filter) => ({ filter, tasks: tasksFor(filter) }));
  const covered = new Set(halves.flatMap((one) => [...one.tasks]));
  const missing = [...whole].filter((one) => !covered.has(one)).sort();
  const twice = [...halves[0].tasks].filter((one) => halves[1].tasks.has(one)).sort();
  const extra = [...covered].filter((one) => !whole.has(one)).sort();

  if (missing.length > 0 || twice.length > 0 || extra.length > 0) {
    console.error(`\n[test-jobs] The two test jobs on Node ${node} do not partition the test tasks.\n`);
    for (const { filter, tasks } of halves) console.error(`    --filter=${filter}  →  ${tasks.size} task(s)`);
    console.error(`    unfiltered          →  ${whole.size} task(s)\n`);

    if (missing.length > 0) {
      console.error(`    NOT RUN BY EITHER JOB — these tests would stop running, silently:`);
      for (const one of missing) console.error(`      • ${one}`);
      console.error("");
    }
    if (twice.length > 0) {
      console.error(`    RUN BY BOTH — paid for twice, and the coverage merge sees it twice:`);
      for (const one of twice) console.error(`      • ${one}`);
      console.error("");
    }
    if (extra.length > 0) {
      console.error(`    IN A HALF BUT NOT IN THE WHOLE — a filter naming something turbo does not schedule:`);
      for (const one of extra) console.error(`      • ${one}`);
      console.error("");
    }
    process.exit(1);
  }

  console.log(
    `[test-jobs] Node ${node}: ${halves[0].tasks.size} + ${halves[1].tasks.size} = ${whole.size} test tasks, ` +
      `each run by exactly one job`,
  );
}

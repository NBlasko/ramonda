import { defineConfig } from "vite";
import { withFloor } from "../../vitest.coverage.mjs";
import { hookTimeout, testTimeout } from "../../vitest.timeout.mjs";
import { configDefaults } from "vitest/config";
import { resolve } from "node:path";
import dts from "vite-plugin-dts";
import { ramonda } from "@ramonda/build/vite";

/**
 * The test files that cannot share a module graph — see `test.projects`: the ones that reset it, and
 * `RowListenerIds`, which renders a row for every id handed out before it and so needs the counter a fresh
 * graph starts: shared, it rendered 138 to 18 626 rows by the files before it, and timed out at 60 s.
 */
const ISOLATED = [
  "src/__tests__/DevtoolsPanelWiring.test.ts",
  "src/__tests__/PurityGuard.test.tsx",
  "src/__tests__/RowListenerIds.test.tsx",
  "src/__tests__/TimerGuard.test.tsx",
  // Renders as many rows as the process has handed out ids: shared, that grew past 100 000 (see the file).
  "src/__tests__/RowListenerIds.test.tsx",
];

export default defineConfig({
  plugins: [
    // The suite as the runtime is written, JSX through `jsx()`; `vitest.compiled.config.ts` runs the same
    // suite through the JSX compiler, and `test` runs both.
    ramonda({ compile: false }),
    dts({
      insertTypesEntry: true,
      rollupTypes: true,
      compilerOptions: {
        stripInternal: true,
      },
    }),
  ],
  build: {
    lib: {
      entry: resolve(__dirname, "src/index.ts"),
      name: "RamondaCore",
      fileName: "index",
      formats: ["es"],
    },
    rollupOptions: {
      // Eksternalizuj samo ono što stvarno nije deo core-a
      external: [/^@ramonda\//],
    },
  },
  // Core cannot resolve its own published name, so point it at the source.
  resolve: {
    alias: {
      "@ramonda/core/jsx-dev-runtime": resolve(__dirname, "src/jsx-dev-runtime.ts"),
      "@ramonda/core/jsx-runtime": resolve(__dirname, "src/jsx-runtime.ts"),
    },
  },
  define: {
    __DEV__: 'process.env.NODE_ENV !== "production"',
    __TEST__: 'process.env.NODE_ENV === "test"',
  },
  // Vitest ostaje isti
  test: {
    /**
     * 97, against 97.95 measured on 2026-08-27, the day the range rewrite merged.
     *
     * The margin is a point rather than nothing so that adding a file with a couple of unreachable
     * production branches does not fail the build; ~40 untested lines does. The weakest files in the
     * package on that day were `core/commit.ts` (91.7%) and `core/Task.ts` (91.1%) — which is where
     * the fifth review round found four faults, in the two files no earlier round had opened.
     */
    coverage: withFloor(97),
    testTimeout,
    hookTimeout,
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    // `*.prod.test.*` cover production-only safety code (the update/mount loop
    // stops) and assume `__DEV__` is false. They only make sense under
    // NODE_ENV=production, so the default (dev) run skips them and `test:prod`
    // runs them alone via vitest.prod.config.ts.
    exclude: [...configDefaults.exclude, "**/*.prod.test.*"],
    /**
     * Two projects, so that only the files that NEED a fresh module graph pay for one.
     *
     * Measured on 2026-12-18: 269 files, ~20 s of tests inside ~340 s of CPU, because building a
     * `jsdom` and running the setup file per file was ~77% of the run — and the suite runs twice,
     * plain and compiled. Without isolation the same run is ~33 s of CPU. What a file leaves behind is
     * put back by `src/test/setup.ts` after each file.
     *
     * The files in `ISOLATED` call `vi.resetModules()`: after it, the next file in that worker gets a
     * second copy of the core beside globals the first one installed on `window`, which is the
     * two-copies case `initDevtoolsBridge` warns about. They keep a worker to themselves — and so does
     * a file whose cost grows with the process-wide id counter, which a shared worker never resets.
     */
    projects: [
      {
        extends: true,
        test: {
          name: "shared",
          isolate: false,
          env: { RAMONDA_SHARED_ENVIRONMENT: "1" },
          exclude: [...configDefaults.exclude, "**/*.prod.test.*", ...ISOLATED],
        },
      },
      { extends: true, test: { name: "isolated", isolate: true, include: ISOLATED } },
    ],
  },
});

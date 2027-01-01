import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { needsCoreFor } from "./core";
import type { RamondaOptions } from "./options";
export type { RamondaOptions } from "./options";
import { RAMONDA_TRANSFORM, check, envDefines, fillIn, lowersDecorators, refuse } from "./settings";

/**
 * Structural, for the same reason as the Vite half: naming esbuild's own types here would make it a
 * dependency of everyone who installs this package.
 */
interface EsbuildOptionsLike {
  jsx?: string;
  jsxImportSource?: string;
  target?: string | string[];
  define?: Record<string, string>;
  platform?: string;
  /** Read for `@ramonda/css`'s proof step — see `PROVE_HANDOFF`. */
  plugins?: readonly unknown[];
}

interface OnLoadResultLike {
  contents?: string;
  loader?: "tsx" | "jsx" | "ts" | "js";
  errors?: { text: string; location: { file: string; line: number; column: number } }[];
  watchFiles?: string[];
}

/** esbuild's own resolver, which a plugin may ask once the build runs. */
type ResolveLike = (
  path: string,
  options: { kind: "import-statement"; importer: string; resolveDir: string },
) => Promise<{ path: string; external: boolean; errors: readonly unknown[] }>;

interface EsbuildPluginLike {
  name: string;
  setup: (build: {
    initialOptions: EsbuildOptionsLike;
    onLoad: (
      options: { filter: RegExp; namespace?: string },
      callback: (args: { path: string }) => Promise<OnLoadResultLike | undefined>,
    ) => void;
    resolve?: ResolveLike;
  }) => void;
}

/**
 * Where this plugin offers its compile step to another plugin: `@ramonda/css`'s, which loads a file
 * holding a style block itself (bug list #30).
 *
 * esbuild hands each file to ONE `onLoad`. A block is not JavaScript, so the compiler cannot parse its
 * file and passes it on; the css plugin then loaded it as plain JSX, and every file with a style in it
 * lost the compile, in either order. Vite chains the two transforms; esbuild cannot, so the css plugin
 * looks for this key on the plugins of the same build and runs the compile on what it produced.
 *
 * `Symbol.for` and not an export, so neither package depends on the other and neither names the other's
 * API. The css package spells the same key, and its test runs the two plugins together.
 */
const COMPILE_HANDOFF = Symbol.for("@ramonda/build:compile-jsx");

/**
 * Where `@ramonda/css`'s plugin offers its proof of a package's needs — the other half of the handoff above.
 *
 * A file this plugin compiles is loaded here, and esbuild gives it to no other `onLoad`: listed first, this plugin
 * took every `.tsx` with JSX and every `.ts` with a `@state` field from the css plugin, whose `onLoad` is where a
 * package's file is proved against the app's config — and one that read a token the app does not declare built
 * without a word. So a file loaded here is proved here first, by the css plugin's own step, in either order.
 */
const PROVE_HANDOFF = Symbol.for("@ramonda/css:prove");

type ProveStep = (code: string, path: string) => Pick<OnLoadResultLike, "errors" | "watchFiles"> | undefined;

/** The css plugin's proof step, when one of the build's plugins offers it. */
function proveStepIn(plugins: readonly unknown[] | undefined): ProveStep | undefined {
  for (const plugin of plugins ?? []) {
    if (typeof plugin !== "object" || plugin === null) continue;
    const step = (plugin as Record<symbol, unknown>)[PROVE_HANDOFF];
    if (typeof step === "function") return step as ProveStep;
  }
  return undefined;
}

/** Compiles one file's JSX for esbuild, with its map inline. `undefined` when there is nothing to compile. */
async function compiledForEsbuild(
  code: string,
  path: string,
  stateModules?: readonly string[],
  resolve?: ResolveLike,
): Promise<OnLoadResultLike | undefined> {
  // Here, on the first file it reads: a build with `compile: false` never loads the parser.
  const { compileJsx } = await import("./compile");
  const compiled = compileJsx(code, path, { stateModules });
  if (compiled === undefined) return undefined;
  await needsCoreFor(compiled.code, async (from) => {
    const found = await resolve?.(from, { kind: "import-statement", importer: path, resolveDir: dirname(path) });
    return found === undefined || found.external || found.errors.length > 0 ? undefined : found.path;
  });
  const map = Buffer.from(JSON.stringify(compiled.map)).toString("base64");
  return {
    contents: `${compiled.code}\n//# sourceMappingURL=data:application/json;base64,${map}\n`,
    loader: loaderOf(path),
  };
}

/** The loader esbuild reads a compiled module with: what its name says it is. */
function loaderOf(path: string): "tsx" | "jsx" | "ts" | "js" {
  if (path.endsWith(".tsx")) return "tsx";
  if (path.endsWith(".jsx")) return "jsx";
  return /\.[cm]?ts$/.test(path) ? "ts" : "js";
}

/**
 * The three settings, ready to spread into a build.
 *
 * ```ts
 * import { build } from "esbuild";
 * import { ramondaOptions } from "@ramonda/build/esbuild";
 *
 * await build({ ...ramondaOptions, entryPoints: ["src/entry-client.tsx"], bundle: true });
 * ```
 *
 * This is the form to reach for when the build is a script, because spreading it is one thing to get
 * right instead of three — and because the alternative is three flags on a command line, kept in
 * step by hand, in every app.
 *
 * Left to infer its literal types rather than annotated with {@link EsbuildOptionsLike}: esbuild's
 * own `jsx` is a union of exact strings, and widening these to `string` would make the spread above
 * fail to type-check in the one place it is meant to be used.
 */
export const ramondaOptions = RAMONDA_TRANSFORM;

/**
 * The `define` entries a build needs, merged with your own.
 *
 * ```ts
 * process.env.NODE_ENV = "production"; // `import.meta.env.DEV` follows it
 * await build({ ...ramondaOptions, define: ramondaDefine() });
 * ```
 *
 * ## Why this is a function and not a key on `ramondaOptions`
 *
 * `ramondaOptions` is spread, and a spread cannot refuse anything. A build that writes its own
 * `define` after the spread — which is what a build that defines anything of its own does —
 * would silently replace the env entries and every `import.meta.env.RAMONDA_PUBLIC_…` read would
 * become a live reference that throws in a browser. A key that is lost by writing the obvious thing
 * is worse than no key, so this asks to be called instead.
 *
 * The plugin form does not need it: it runs after the options are assembled, so it can merge into
 * whatever is there.
 *
 * Reads `process.env` at BUILD time, which is when the values exist and when they can be baked in.
 * Only `RAMONDA_PUBLIC_*` is read — see `publicEnv`.
 */
export function ramondaDefine(own: Record<string, string> = {}): Record<string, string> {
  // `ssr` is not knowable here — this is called before the build object exists — so it defaults to
  // `false` and a server build that cares says `"import.meta.env.SSR": "true"` in `own`, which wins.
  return { ...envDefines(process.env), ...own };
}

/**
 * The same settings as a plugin, for a build whose options are assembled somewhere you cannot reach
 * — a tool that calls esbuild for you and takes plugins.
 *
 * It fills in anything the build did not set, and **refuses** a target that would leave Ramonda's
 * decorators in the output rather than overriding it. See {@link lowersDecorators} for what that
 * target does, and the Vite plugin's note for why refusing is the right answer.
 *
 * There is one asymmetry with Vite worth knowing: esbuild's default target is `esnext`, so a build
 * that never mentions a target has already chosen the broken one. That is why an unset target here
 * is filled in rather than left alone.
 */
export function ramonda(settings: RamondaOptions = {}): EsbuildPluginLike {
  /** This build's resolver. The css plugin calls the handoff below with a file and no build. */
  let resolve: ResolveLike | undefined;
  const plugin: EsbuildPluginLike = {
    name: "ramonda",
    setup(build) {
      resolve = build.resolve;
      const options = build.initialOptions;

      // The same refusal the Vite half makes, from the same helper. These two drifted apart once —
      // this side kept a disagreeing value with `??=` while the other silently replaced it — and a
      // package whose whole point is that config cannot be got wrong quietly cannot afford that.
      check("this esbuild build", options);

      const target = options.target;
      if (target !== undefined && !lowersDecorators(target)) throw refuse("this esbuild build's `target`", target);

      Object.assign(options, fillIn(options));

      /**
       * Merged UNDER whatever the build already said, so a build that defines a name itself keeps its
       * own value — and merged rather than assigned, because replacing `define` would take away
       * `__DEV__` and everything else a build depends on.
       */
      // `platform` is the only place `import.meta.env.SSR` can be read from honestly, and the plugin is
      // the one form that gets to see it.
      options.define = { ...envDefines(process.env, { ssr: options.platform === "node" }), ...options.define };

      // The JSX compiler reads each module as the app wrote it; esbuild then compiles what is left.
      if (settings.compile !== false) {
        // Files only — a module another plugin made up has no path to read — and never a package's.
        // JSX to turn into templates, and `@state` fields to write — those are in `.ts` too.
        const prove = proveStepIn(options.plugins);
        build.onLoad({ filter: /\.(?:[jt]sx|[cm]?[jt]s)$/, namespace: "file" }, async (args) => {
          if (/[\\/]node_modules[\\/]/.test(args.path)) return undefined;
          const code = await readFile(args.path, "utf8");
          const compiled = await compiledForEsbuild(code, args.path, settings.stateModules, resolve);
          // Handed on, it reaches the css plugin's own `onLoad`; loaded here, it is proved here.
          if (compiled === undefined) return undefined;
          return prove?.(code, args.path) ?? compiled;
        });
      }
    },
  };
  // Offered only when this plugin compiles: `compile: false` is a build that wants esbuild's own JSX.
  // With this plugin's own settings: a file another plugin loads is compiled as one this plugin loads.
  const handoff = (code: string, path: string) => compiledForEsbuild(code, path, settings.stateModules, resolve);
  return settings.compile === false ? plugin : Object.assign(plugin, { [COMPILE_HANDOFF]: handoff });
}

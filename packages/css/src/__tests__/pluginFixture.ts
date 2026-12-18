import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { virtualFile } from "../compiler/virtual";
import { NO_COMPILER, init } from "../adapters/plugin";

/**
 * The language service plugin, driven the way an editor drives one: a real `ts.LanguageService`, the
 * plugin's own proxy over it, and every question asked at a position in the AUTHOR's file.
 *
 * This is the half that decides whether the feature is usable. A type nobody meets until CI is a
 * type nobody writes against, so the assertions are about what an editor shows: the property names
 * while a name is being typed, the value union while a value is, a hover, and — the loud one — that
 * a correct block gets no red squiggle even though the file does not parse as TypeScript.
 */
/*
 * What the `plugin*.test.ts` files share. One file once, split by subject so the suite's wall time is
 * not one file's.
 */

export const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const FILE = join(PACKAGE, "src", "__tests__", "Card.tsx");
export const JSX_FILE = join(PACKAGE, "src", "__tests__", "jsx.d.ts");

export const JSX_TYPES = `
declare namespace JSX {
  interface IntrinsicElements {
    div: { id?: string; className?: string; children?: unknown };
  }
  interface Element { readonly _brand: unique symbol }
}
`;

/** The caret, marked in the source so a test never counts characters. */
export const CARET = "/*|*/";

/**
 * A language service over one file, with the plugin's proxy in front of it — which is exactly the
 * arrangement `tsserver` builds.
 */
export function editor(
  marked: string,
  config: { properties?: string; as?: string; [NO_COMPILER]?: boolean } = {
    properties: join(PACKAGE, "src", "properties"),
  },
) {
  const source = marked.replace(CARET, "");
  const caret = marked.indexOf(CARET);
  /**
   * The file is in the program under its NORMALISED path — which is the only way a program works —
   * and also answers to the spelling the editor uses, exactly as a filesystem does: both paths open
   * one file. `config.as` is that second spelling, and the questions are asked under it.
   */
  const files: Record<string, string> = { [FILE]: source, [JSX_FILE]: JSX_TYPES };
  if (config.as !== undefined) files[config.as] = source;

  /**
   * A host, built fresh each time it is asked for.
   *
   * Two are needed and they cannot be one: the plugin patches the host it is given IN PLACE, so a
   * control sharing it would be measuring the plugin. Spreading the patched one does not help — the
   * patched method comes with it — and taking the control BEFORE builds a program from the author's
   * text that the version never invalidates, so every later answer comes from a stale one. Measured,
   * as a thousand global-scope completions where the property names belong.
   */
  const makeHost = (): ts.LanguageServiceHost => ({
    getScriptFileNames: () => [FILE, JSX_FILE],
    getScriptVersion: () => "1",
    getScriptSnapshot: (name) => {
      const text = files[name] ?? ts.sys.readFile(name);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => PACKAGE,
    getCompilationSettings: () => ({
      jsx: ts.JsxEmit.Preserve,
      strict: true,
      target: ts.ScriptTarget.ES2022,
      types: [],
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    }),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (name) => files[name] !== undefined || ts.sys.fileExists(name),
    readFile: (name) => files[name] ?? ts.sys.readFile(name),
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  });

  const host = makeHost();

  const plain = ts.createLanguageService(host);
  /**
   * What `tsserver`'s own `Project` provides, and a bare host does not.
   *
   * `toLineColumnOffset` asks the host for a source file and falls back to `readFile` when there is
   * none — so a plain harness reads the AUTHOR's text and cannot see the fault this exists for. The
   * real editor hands over the PROGRAM's file, which holds the virtual text. Without this line the
   * assertions below pass whether or not the proxy does anything.
   */
  (host as { getSourceFileLike?: (name: string) => ts.SourceFile | undefined }).getSourceFileLike = (name) =>
    plain.getProgram()?.getSourceFile(name);
  const service = init({ typescript: ts }).create({ languageService: plain, languageServiceHost: host, config });

  /** What a service with no plugin at all says — see `makeHost` for why it needs its own. */
  const withoutThePlugin = () => ts.createLanguageService(makeHost()).getSyntacticDiagnostics(FILE);

  /**
   * The same questions asked of the virtual file with NOTHING mapped back — the control for every
   * test that asserts a diagnostic was dropped. An empty list is what a broken plugin returns too.
   */
  const unmapped = () => {
    const proxyHost: ts.LanguageServiceHost = Object.create(host);
    proxyHost.getScriptSnapshot = (name) => {
      if (name !== FILE) return host.getScriptSnapshot(name);
      const file = virtualFile(source, { properties: config.properties, tolerant: true });
      return file === undefined ? host.getScriptSnapshot(name) : ts.ScriptSnapshot.fromString(file.code);
    };
    return ts.createLanguageService(proxyHost).getSemanticDiagnostics(FILE);
  };

  return { service, plain, withoutThePlugin, caret, source, unmapped };
}

export const names = (marked: string) => {
  const { service, caret } = editor(marked);
  return service.getCompletionsAtPosition(FILE, caret, undefined)?.entries.map((entry) => entry.name) ?? [];
};

export const SOME_PROPERTIES = ["display", "color", "padding", "position", "gap"];
export const POSITION_VALUES = ["static", "relative", "absolute", "sticky", "fixed"];

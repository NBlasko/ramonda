/** What `ramonda()` can be told, from Vite and from esbuild alike. */
export interface RamondaOptions {
  /**
   * Compile JSX into templates and holes (see `compile.ts`). On unless set to `false`, which is for
   * telling whether a fault is the compiler's: the same app, built the way it was before it existed.
   */
  compile?: boolean;
  /**
   * The modules whose `state` export is `@state`, by the specifier an import names — that specifier, or one that ends
   * in it after a `/`: `"index"` reads `"../index"`, not `"./reindex"`. `["@ramonda/core"]` unless set. The compile writes each `@state` field it reads as a signal and a getter and setter on the class. Core's
   * own suite names its own files here; an app has no reason to.
   */
  stateModules?: readonly string[];
}

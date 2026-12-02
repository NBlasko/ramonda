/** The older spelling of an import, still TypeScript: `import … = require(…)`, of a value and of a type. */
import Shown = require("../a/Public");
import type Shape = require("../a/Public");
export const old: Shape.Shape = { n: Shown.shown };

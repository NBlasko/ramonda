/** Every spelling of an import, each to be read as one. */
import type { Shape } from "../a/Public";
import { $color } from "../../../css-system";
export { shown } from "@/modules/a/Public";
export const load = () => import("../a/parts/Private");
export const sized: Shape = { n: 1 };
export const colour = $color.accent;

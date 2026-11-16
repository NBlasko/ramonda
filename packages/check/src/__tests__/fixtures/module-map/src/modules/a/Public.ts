/** In module `a`'s root: public. */
import { hidden } from "./parts/Private";
export interface Shape {
  n: number;
}
export const shown = hidden + 1;

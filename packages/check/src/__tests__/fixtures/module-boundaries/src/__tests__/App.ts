// A test file — in `__tests__/`, which the analyzer reads as one — may import whatever it renders.
import { inner } from "../modules/a/parts/Inner";
import { settings } from "../settings";
export const t = [inner, settings];

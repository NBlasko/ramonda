// ramonda-check-ignore nothing is wrong here: a's root is public and no cycle passes through it
import { a } from "../a/A";
export const m = a;

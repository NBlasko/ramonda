import type { Rows } from "../Table";

/** Private to `heavy`, and counted with it. */
export const value = (row: Rows): number => row.c1.value + row.c8.value;

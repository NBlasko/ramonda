import { idOf, type Id } from "../base/Id";
import { label } from "../light/Label";

/** Generic code: the checker instantiates a mapped type for every key of every row. */
type Deep<T> = { [K in keyof T]: T[K] extends object ? Deep<T[K]> : T[K] };
type Row<N extends number> = { [K in `c${N}`]: { value: N; id: Id<"cell"> } };
export type Rows = Deep<Row<1> & Row<2> & Row<3> & Row<4> & Row<5> & Row<6> & Row<7> & Row<8>>;
export const rows: Rows[] = [];
export const first = (rows: Rows[]): Deep<Rows> | undefined => rows[0];
export const cell = { id: idOf("cell", 1), label };

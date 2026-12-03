/** Imported by both other modules: checked before either. */
export type Id<T extends string> = `${T}:${number}`;
export const idOf = <T extends string>(kind: T, n: number): Id<T> => `${kind}:${n}`;

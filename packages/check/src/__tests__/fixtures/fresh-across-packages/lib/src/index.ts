/** A package's own source, mapped by the project's `paths` as a workspace maps one. */
declare const DEV: boolean;
const HELD = { dense: true };

/** Builds a new object on every call. */
export function settings(): { dense: boolean } {
  return { dense: true };
}

/** Builds one only in development, and hands back the one it holds otherwise. */
export function guarded(): { dense: boolean } {
  if (DEV) return { ...HELD };
  return HELD;
}

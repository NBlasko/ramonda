/** The project's own helper: it builds a new object on every call. */
export function ownSettings(): { dense: boolean } {
  return { dense: true };
}

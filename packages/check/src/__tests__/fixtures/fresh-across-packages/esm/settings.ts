/** The project's own helper, in a folder whose `package.json` only says how its files load. */
export function esmSettings(): { dense: boolean } {
  return { dense: true };
}

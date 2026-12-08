/** A helper in another file, reached through an import: `resolve` follows it to its signature. */
export function readsTickElsewhere(owner: { tick: number }): number {
  return owner.tick;
}

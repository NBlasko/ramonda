let steps = 0;

/** Counts one step of a reading that would take very many without what keeps it short. */
export function countStep(): void {
  steps++;
}

/** For the tests that a reading stays short: a count is the same on a busy machine, and a time is not. */
export function stepsSoFar(): number {
  return steps;
}

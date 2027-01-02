import { askOfTheMounting } from "../core/serverWork";

/**
 * Tells a server render that this component may end up showing a failure in place of its data.
 *
 * Call it in `@mounted`, before the first `await`. `ask` is called once, when the page is final: answer with the
 * error, or with `undefined` or `false` when the data is there. A component that left the page is not asked. A question and not a report, because a load that failed can
 * succeed later in the same render. The answer reaches the caller as `failed`, beside the page.
 *
 * In the browser it does nothing.
 */
export function reportServerFailure(ask: () => unknown): void {
  askOfTheMounting(ask);
}

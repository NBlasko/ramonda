import { getServerWorkCollector } from "../core/serverWork";

/**
 * Tells a server render that this component may end up showing a failure in place of its data.
 *
 * Call it in `@mounted`, before the first `await`. `ask` is called once, when the page is final: answer with the
 * error, or with `undefined` when the data is there. A question and not a report, because a load that failed can
 * succeed later in the same render. The answer reaches the caller as `failed`, beside the page.
 *
 * In the browser it does nothing.
 */
export function reportServerFailure(ask: () => unknown): void {
  getServerWorkCollector()?.questions.push(ask);
}

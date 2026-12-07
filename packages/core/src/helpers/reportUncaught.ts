/**
 * An error reported as the platform reports an uncaught one: `reportError` where there is one — an
 * `error` event on the window, then the console unless a listener took it — and the same by hand
 * where there is not.
 */
export function reportUncaught(error: unknown): void {
  if (typeof reportError === "function") {
    reportError(error);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  const unheard =
    typeof window === "undefined" ||
    typeof ErrorEvent === "undefined" ||
    window.dispatchEvent(new ErrorEvent("error", { error, message, cancelable: true }));
  if (unheard) console.error(error);
}

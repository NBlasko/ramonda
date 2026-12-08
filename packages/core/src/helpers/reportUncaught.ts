/**
 * An error reported as the platform reports an uncaught one: `reportError` where there is one — an
 * `error` event on the window, then the console unless a listener took it — and the same by hand
 * where there is not. Without a window — a server render — no page hears it, and it goes to the
 * console: a runtime's own `reportError` there treats it as an error the process did not catch.
 */
export function reportUncaught(error: unknown): void {
  if (typeof window === "undefined") {
    console.error(error);
    return;
  }
  if (typeof reportError === "function") {
    reportError(error);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  const unheard =
    typeof ErrorEvent === "undefined" ||
    window.dispatchEvent(new ErrorEvent("error", { error, message, cancelable: true }));
  if (unheard) console.error(error);
}

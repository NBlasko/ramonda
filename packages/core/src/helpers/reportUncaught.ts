/**
 * An error reported as the platform reports an uncaught one: `reportError` where there is one — an
 * `error` event on the global, then the console unless a listener took it — and the same by hand
 * on a page where there is not. An error of a server render goes to the console: nothing listens
 * there, and a server runtime's own `reportError` treats it as one the process did not catch.
 */
export function reportUncaught(error: unknown, server = false): void {
  if (!server && typeof reportError === "function") {
    reportError(error);
    return;
  }
  if (!server && typeof window !== "undefined" && typeof ErrorEvent !== "undefined") {
    let message = "";
    try {
      message = error instanceof Error ? error.message : String(error);
    } catch {
      // A value whose reads throw — a revoked Proxy — is reported without a message.
    }
    if (!window.dispatchEvent(new ErrorEvent("error", { error, message, cancelable: true }))) return;
  }
  console.error(error);
}

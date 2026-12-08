/**
 * An error reported as the platform reports an uncaught one: `reportError` where there is one — an
 * `error` event on the global, then the console unless a listener took it — and the same by hand
 * on a page where there is not. Outside a page and a worker — a server render, also on a runtime
 * that has a `window` and no `document` — nothing listens, and it goes to the console: a server
 * runtime's own `reportError` treats it as an error the process did not catch.
 */
export function reportUncaught(error: unknown): void {
  const page = typeof window !== "undefined" && typeof document !== "undefined";
  const worker = !page && (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== undefined;
  if ((page || worker) && typeof reportError === "function") {
    reportError(error);
    return;
  }
  if (page && typeof ErrorEvent !== "undefined") {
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

import type { ServerWork } from "./serverWork";

/**
 * A page being rendered on the server.
 *
 * Pages render side by side: while one waits for its data, another goes on. Everything a render keeps at module
 * level belongs to one page at a time, so a page brings its own: its DOM on the global names, and its queues,
 * head, portals and request in the modules that hold them. All of it is in place only while a piece of the page's
 * work runs, and a piece is synchronous, so no other page can come in between.
 *
 * A component finds its page through its `serverWork`, as it finds the rest of its render.
 */
export interface Page {
  /** Runs a synchronous piece of this page's work with the page's own state in place. */
  enter<T>(work: () => T): T;
  /** A piece that nobody waits for threw: the page fails with it, and no other page does. */
  fail(error: unknown): void;
  /** The page's render, for a part of it that is built after the first mount. */
  work?: ServerWork;
}

let entered: Page | undefined;

export function setEnteredPage(page: Page | undefined): Page | undefined {
  const before = entered;
  entered = page;
  return before;
}

export function getEnteredPage(): Page | undefined {
  return entered;
}

/** Whether `page` has to be entered before its component is touched. Never in a browser, which has no pages. */
export function isOutside(page: Page | undefined): page is Page {
  return page !== undefined && page !== entered;
}

/** `queueMicrotask`, for work that belongs to the page it is asked for on. */
export function later(work: () => void): void {
  if (entered === undefined) return queueMicrotask(work);
  laterOn(entered, work);
}

/** In a function of its own: written in `later`, the closure is made ready on every call, in a browser too. */
function laterOn(page: Page, work: () => void): void {
  queueMicrotask(() => enterOrFail(page, work));
}

/** For work whose caller is not the page: thrown there, from a timer say, an error would end the process. */
export function enterOrFail(page: Page, work: () => void): void {
  try {
    page.enter(work);
  } catch (error) {
    page.fail(error);
  }
}

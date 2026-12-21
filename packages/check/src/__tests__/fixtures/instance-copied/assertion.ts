import { Hook } from "@ramonda/core";

/** Reported once: `<T>this`, the assertion a `.ts` file can write and a `.tsx` file cannot. */
export class Asserted extends Hook {
  sent() {
    return JSON.stringify(<object>this);
  }
}

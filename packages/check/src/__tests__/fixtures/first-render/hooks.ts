import { Hook, state } from "@ramonda/core";

export class Sized extends Hook {
  @state width = window.innerWidth; // REPORT a hook the page uses
}

export class Guarded extends Hook {
  @state width = 0;
  start() {
    this.width = window.innerWidth; // quiet: called by an event
  }
}

export class ByName extends Hook<{ at: number }> {}
export class Listening extends Hook<{ width: number; on: () => number }> {}

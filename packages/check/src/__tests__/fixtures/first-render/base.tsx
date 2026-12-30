import { Component } from "@ramonda/core";
import { ByName } from "./hooks";

class Shared extends Component {
  language = navigator.language; // REPORT the render of what extends it shows it
  side() {
    return window.scrollX; // quiet: Based writes its own
  }
  kept() {
    return 0;
  }
  render() {
    return <p>{this.side() + this.language + this.kept()}</p>;
  }
}

export class Based extends Shared {
  side() {
    return 0;
  }
  kept() {
    return window.scrollY; // REPORT the inherited render calls this one
  }
}

class Handing extends Component {
  options() {
    return { at: window.visualViewport.scale }; // quiet: Handed writes its own
  }
  byName = this.use(ByName, this.options);
}

export class Handed extends Handing {
  options() {
    return { at: window.screen.width }; // REPORT it throws
  }
}

/** The same base again: its lines are reported once. */
export class Again extends Shared {
  side() {
    return 1;
  }
}

export class Own extends Shared {
  render() {
    return <p>{window.name}</p>;
  }
}

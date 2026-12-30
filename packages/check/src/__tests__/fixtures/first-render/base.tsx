import { Component } from "@ramonda/core";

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

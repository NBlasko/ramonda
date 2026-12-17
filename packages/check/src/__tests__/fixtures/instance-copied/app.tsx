import { Component, Hook, state } from "@ramonda/core";

/** Reported, three times: a spread, `Object.assign` from it, `structuredClone` — the last inside an arrow. */
export class Copies extends Component {
  @state items: string[] = [];
  snapshot() {
    return { ...this }; // REPORT spread
  }
  into(target: object) {
    Object.assign(target, this); // REPORT assign
  }
  later = () => structuredClone(this); // REPORT clone
  render() {
    return <div />;
  }
}

/** Reported: a hook copying itself is the same copy. */
export class Store extends Hook {
  @state total = 0;
  saved() {
    return Object.assign({}, this); // REPORT assign
  }
}

/** Not reported: fields named one by one, writes INTO the instance, `this` a function or a static binds. */
export class Names extends Component {
  @state items: string[] = [];
  saved() {
    return { items: this.items };
  }
  load(saved: { items: string[] }) {
    Object.assign(this, saved);
  }
  helper() {
    return function (this: object) {
      return { ...this };
    };
  }
  api = {
    dump() {
      return Object.assign({}, this);
    },
    get copy() {
      return { ...this };
    },
    set into(target: object) {
      Object.assign(target, this);
    },
  };
  makeApi() {
    return {
      snapshot() {
        return structuredClone(this);
      },
    };
  }
  static copy() {
    return { ...this };
  }
  render() {
    return <div />;
  }
}

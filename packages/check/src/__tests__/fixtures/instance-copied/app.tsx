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

/** Reported: a read of its own properties as a whole, which leaves out a `@state` field the build writes. */
export class Lists extends Component {
  @state items: string[] = [];
  sent() {
    return JSON.stringify(this); // REPORT stringify
  }
  names() {
    return [
      Object.keys(this), // REPORT list
      Object.values(this), // REPORT list
      Object.entries(this), // REPORT list
      Object.getOwnPropertyNames(this), // REPORT list
      Object.getOwnPropertyDescriptors(this), // REPORT list
      Reflect.ownKeys(this), // REPORT list
    ];
  }
  walk() {
    const names: string[] = [];
    for (const name in this) names.push(name); // REPORT for-in
    return names;
  }
  render() {
    return <div />;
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
  fields() {
    const names: string[] = [];
    for (const name in this.items) names.push(name);
    return [
      JSON.stringify(this.items),
      JSON.stringify({ cart: this }),
      Object.keys(this.items),
      Object.freeze(this),
      names,
    ];
  }
  lister = {
    names() {
      return [Object.keys(this), JSON.stringify(this)];
    },
  };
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

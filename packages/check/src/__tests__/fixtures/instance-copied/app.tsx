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
  plain?: number;
  saved() {
    return Object.assign({}, this); // REPORT assign
  }
}

/** Reported: a read of its own properties, which with the build does not see a `@state` field. */
export class Lists extends Component {
  @state items: string[] = [];
  sent() {
    return JSON.stringify(this); // REPORT stringify
  }
  names() {
    return [
      Object.keys(this), // REPORT own
      Object.values(this), // REPORT own
      Object.entries(this), // REPORT own
      Object.getOwnPropertyNames(this), // REPORT own
      Object.getOwnPropertyDescriptors(this), // REPORT own
      Reflect.ownKeys(this), // REPORT own
      Object.getOwnPropertySymbols(this), // REPORT own
      Object.getOwnPropertyDescriptor(this, "items"), // REPORT own
      Reflect.getOwnPropertyDescriptor(this, "items"), // REPORT own
      Object.hasOwn(this, "items"), // REPORT own
      this.hasOwnProperty("items"), // REPORT own
      this.propertyIsEnumerable("items"), // REPORT own
      Object.prototype.hasOwnProperty.call(this, "items"), // REPORT own
      {}.propertyIsEnumerable.apply(this, ["items"]), // REPORT own
    ];
  }
  /** A type around `this` is still the instance. */
  typed() {
    return [
      Object.keys(this as Record<string, unknown>), // REPORT own
      JSON.stringify(this as object), // REPORT stringify
      { ...this! }, // REPORT spread
      structuredClone(this satisfies object), // REPORT clone
    ];
  }
  clear() {
    delete (this as { items?: string[] }).items; // REPORT delete
    delete (this as Record<string, unknown>)["items"]; // REPORT delete
    Reflect.deleteProperty(this, "items"); // REPORT delete
  }
  walk() {
    const names: string[] = [];
    for (const name in this) names.push(name); // REPORT for-in
    return names;
  }
  inside() {
    return [
      JSON.stringify({ cart: this }), // REPORT stringify
      JSON.stringify([1, { at: [this] }] as const), // REPORT stringify
      structuredClone({ at: this as object }), // REPORT clone
    ];
  }
  render() {
    return <Row {...this} />; // REPORT spread
  }
}

/** A `const` outside every class holds no instance of one. */
const top = this as unknown as object;

/** A hook class only a call returns: which one, the syntax does not say. */
function pick(): typeof Store {
  return Store;
}

/** Something else with a `use` of its own. */
const shared = { use: (_: unknown) => ({}) };

/** Reported: a hook in a field, and a `const` that holds an instance, are the instance too. */
export class Holds extends Component {
  store = this.use(Store) as Store;
  picked = this.use(pick());
  bag = { a: 1 };
  @state count = 0;
  sent(name: string) {
    const self = this;
    const held = this.store;
    const { store } = this;
    const { store: renamed } = this;
    const { props, ...rest } = this; // REPORT rest
    let other: object = {};
    ({ ...other } = this); // REPORT rest
    return [
      { ...this.store }, // REPORT spread
      JSON.stringify(this["store"]), // REPORT stringify
      Object.keys(self), // REPORT own
      structuredClone(held), // REPORT clone
      Object.entries(store), // REPORT own
      JSON.stringify({ at: renamed }), // REPORT stringify
      Object.defineProperty(this, "count", { enumerable: false }), // REPORT define
      Object.defineProperties(self, { bag: {}, count: { enumerable: false } }), // REPORT define
      Object.defineProperties(this, { [name]: {} }), // REPORT define
      Object.hasOwn(this, name), // REPORT own
      Object.hasOwn(this.picked, "bag"), // REPORT own
      Reflect.defineProperty(this.store, "total", { enumerable: false }), // REPORT define
      delete (held as { total?: number }).total, // REPORT delete
      props,
      rest,
      other,
    ];
  }
  render() {
    return <Row {...this.store} />; // REPORT spread
  }
}

/** Reported: a hook field the class inherits is the same hook. */
export class HoldsMore extends Holds {
  more() {
    const { store } = this;
    return [
      Object.keys(this.store), // REPORT own
      JSON.stringify(store), // REPORT stringify
      Object.hasOwn(this, "count"), // REPORT own
    ];
  }
}

/**
 * Not reported: one property, named, that is not a `@state` field — the same own property with the build and without.
 */
export class PlainKeys extends Component {
  @state items: string[] = [];
  store = this.use(Store) as Store;
  timer?: number;
  stop() {
    delete this.timer;
    delete this["timer"];
    delete this.store.plain;
    Reflect.deleteProperty(this, "timer");
    return [
      Object.hasOwn(this, "timer"),
      this.hasOwnProperty("timer"),
      this.propertyIsEnumerable(`timer`),
      Object.prototype.hasOwnProperty.call(this, "timer"),
      {}.propertyIsEnumerable.apply(this, ["timer"]),
      Object.getOwnPropertyDescriptor(this, "store"),
      Reflect.getOwnPropertyDescriptor(this.store, "plain"),
      Object.defineProperty(this, "timer", { enumerable: false }),
      Reflect.defineProperty(this, "timer", { enumerable: false }),
      Object.defineProperties(this, { timer: {}, store: {} }),
    ];
  }
  render() {
    return <div />;
  }
}

/** Not reported: a `let`, a field no `this.use` made, a value read off the hook, props. */
export class HoldsNot extends Component {
  store = this.use(Store) as Store;
  bag = { a: 1 };
  made = { total: 0 };
  elsewhere = shared.use(Store);
  sent() {
    const { store: notThis } = { store: this.bag };
    let self: object = this;
    const { props } = this;
    const { bag } = this;
    const total = this.store.total;
    return [
      Object.keys(self),
      Object.keys(props),
      Object.keys(bag),
      { ...this.bag },
      { ...this.props },
      Object.keys(this.made),
      JSON.stringify(total),
      Object.keys(this.store.total),
      Object.defineProperty(this.bag, "a", { enumerable: false }),
      Object.keys(this.elsewhere),
      Object.keys(notThis),
      Object.keys(top),
    ];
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
    const saved: Record<string, unknown> = { items: this.items };
    delete saved.items;
    return [
      JSON.stringify(this.items),
      JSON.stringify({ items: this.items }),
      JSON.stringify([this.items], null, 2),
      structuredClone({ items: this.items }),
      Object.keys(this.items),
      Object.freeze(this),
      names,
      "items" in this,
      Reflect.get(this, "items"),
      Reflect.has(this, "items"),
      Object.hasOwn(saved, "items"),
      saved.hasOwnProperty("items"),
      Object.prototype.hasOwnProperty.call(saved, "items"),
      this.items.hasOwnProperty(0),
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
    return <Row items={this.items} />;
  }
}

/** A child to spread into. */
export class Row extends Component<{ items?: string[] }> {
  render() {
    return <div />;
  }
}

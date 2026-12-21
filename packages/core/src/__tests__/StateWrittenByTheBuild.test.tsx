import { afterEach, describe, expect, test, vi } from "vitest";
import { getDOM } from "../test/setup";
import { Component, persist, state } from "../index";
import { PERSIST_KEYS, STATE_KEYS } from "../helpers/constants";

/**
 * What `@state` costs an instance to construct, counted rather than timed: through the decorator, one
 * `Object.defineProperty` on the instance for each field — most of what a field cost (measured, five fields:
 * 6.5–6.7 µs against 1.4–1.6 written by the build) — and none at all when the build writes the field as a signal in a slot with a getter
 * and setter on the class. The compiled run of this suite goes through the build; the plain run through the
 * decorator. Both behave the same: every other test of `@state` runs in both.
 */
const compiled = process.env.RAMONDA_COMPILED === "1";

describe("a @state field as the instance is constructed", () => {
  afterEach(() => vi.restoreAllMocks());

  test("defines nothing on the instance when the build wrote it; one property a field through the decorator", async () => {
    class Card extends Component {
      @state title = "a";
      @state open = false;
      @state count = 0;
      render() {
        return <b>{`${this.title}${this.open}${this.count}`}</b>;
      }
    }
    const defined: [object, PropertyKey][] = [];
    const real = Object.defineProperty;
    vi.spyOn(Object, "defineProperty").mockImplementation((target, key, descriptor) => {
      defined.push([target as object, key]);
      return real(target, key, descriptor);
    });
    const app = await getDOM<Card>(<Card />);
    vi.restoreAllMocks();
    // The fields' own names, on the instance: the framework defines other things there, the same in both runs.
    const fields = new Set<PropertyKey>(["title", "open", "count"]);
    const onTheInstance = defined.filter(([target, key]) => target === app.instance && fields.has(key)).length;
    expect({ onTheInstance, shown: app.container.textContent }).toEqual({
      onTheInstance: compiled ? 0 : 3,
      shown: "afalse0",
    });
    app.instance.count = 2;
    await app.settle();
    expect(app.container.textContent).toBe("afalse2");
  });
});

/**
 * A class the build wrote, extended by one it did not — a class expression keeps the decorator: the subclass's
 * names hold the base's too, so its whole state reaches the hydration blob and the inspector.
 */
describe("a subclass the build did not write, of a base it did", () => {
  test("holds the base's state names and its own", async () => {
    class Base extends Component {
      @state count = 1;
      render() {
        return <b>{`${this.count}`}</b>;
      }
    }
    const Derived = class extends Base {
      @state open = true;
    };
    const app = await getDOM<InstanceType<typeof Derived>>(<Derived />);
    const names = (app.instance as unknown as Record<symbol, Set<string>>)[STATE_KEYS];
    expect([...names].sort()).toEqual(["count", "open"]);
  });
});

/**
 * A class whose prototype takes no new property — frozen after its definition, or by a static block of its own — still
 * names its fields: the names go on each instance instead, and the state renders, in both runs.
 */
describe("a class whose prototype is frozen", () => {
  const names = (instance: object, key: symbol) => [...((instance as Record<symbol, Set<string>>)[key] ?? [])].sort();

  test("after its definition", async () => {
    class Card extends Component {
      @state count = 1;
      @persist label = "a";
      render() {
        return <b>{`${this.label}${this.count}`}</b>;
      }
    }
    Object.freeze(Card.prototype);
    const first = await getDOM<Card>(<Card />);
    const second = await getDOM<Card>(<Card />);
    expect([names(second.instance, STATE_KEYS), names(second.instance, PERSIST_KEYS)]).toEqual([["count"], ["label"]]);
    first.instance.count = 2;
    await first.settle();
    expect([first.container.textContent, second.container.textContent]).toEqual(["a2", "a1"]);
  });

  test("by a static block of its own, and a subclass of it holds the base's names and its own", async () => {
    class Card extends Component {
      static {
        Object.freeze(Card.prototype);
      }
      @state count = 1;
      render() {
        return <b>{`${this.count}`}</b>;
      }
    }
    class Wide extends Card {
      @state open = true;
    }
    const card = await getDOM<Card>(<Card />);
    const wide = await getDOM<Wide>(<Wide />);
    expect([names(card.instance, STATE_KEYS), names(wide.instance, STATE_KEYS)]).toEqual([
      ["count"],
      ["count", "open"],
    ]);
    card.instance.count = 3;
    await card.settle();
    expect(card.container.textContent).toBe("3");
  });
});

/**
 * The build writes a class's names by a statement after the class, so its static blocks run first: an instance one
 * makes, and a subclass one declares, still hold every name of the class — in both runs.
 */
describe("a class used while it is defined", () => {
  const names = (instance: object) => [...((instance as Record<symbol, Set<string>>)[STATE_KEYS] ?? [])].sort();

  test("a subclass its static block declares holds the base's names and its own", async () => {
    class Base extends Component {
      @state a = 1;
      static Sub: typeof Base;
      static {
        class Sub extends Base {
          @state b = 2;
        }
        Base.Sub = Sub;
      }
      render() {
        return <b>{`${this.a}`}</b>;
      }
    }
    const Sub = Base.Sub;
    const app = await getDOM<Base>(<Sub />);
    expect(names(app.instance)).toEqual(["a", "b"]);
  });

  test("an instance its static block makes, then freezes the prototype, holds its names", () => {
    class Theme extends Component {
      @state mode = "dark";
      static shared: Theme;
      static {
        Theme.shared = new Theme({} as never, undefined as never);
        Object.freeze(Theme.prototype);
      }
      render() {
        return <b>{this.mode}</b>;
      }
    }
    expect(names(Theme.shared)).toEqual(["mode"]);
  });
});

/**
 * A field written before its initializer ran — by a base class's constructor — is a plain value until then, and the
 * initializer's value replaces it, as with no build: nothing throws, and the field is state from then on.
 */
describe("a @state field written before its initializer ran", () => {
  test("does not throw, and is state once initialized", async () => {
    class Base extends Component {
      constructor(...args: ConstructorParameters<typeof Component>) {
        super(...args);
        this.reset();
      }
      reset() {
        (this as unknown as { count: number }).count = 5;
      }
      render() {
        return <b>{`${(this as unknown as { count: number }).count}`}</b>;
      }
    }
    class Derived extends Base {
      @state count = 0;
    }
    const app = await getDOM<Derived>(<Derived />);
    expect(app.container.textContent).toBe("0");
    app.instance.count = 3;
    await app.settle();
    expect(app.container.textContent).toBe("3");
  });
});

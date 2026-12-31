import { describe, expect, test } from "vitest";
import { getDOM } from "../test/setup";
import { Component, Hook, Listener } from "../index";

/**
 * A hook's prop that takes one of a few values, written as that value: `size: "s"`, with no `as const`.
 *
 * Checked by the compiler, in `pnpm check-types`: each `@ts-expect-error` fails the build once what it expects is
 * not reported. Every case below that compiles did not before `use` asked for literals, and the one in `beside`
 * crashed the compiler rather than being refused.
 */
type Size = "s" | "m";

class Sized extends Hook<{ size: Size; tags?: string[]; run?: (n: number) => void }> {
  get size() {
    return this.props.size;
  }
}
class Nested extends Hook<{ at: { side: "left" | "right" }; rows?: { level: 1 | 2 }[] }> {}
class Leveled extends Hook<{ level: 1 | 2; open?: true }> {}
class Values<T> extends Hook<{ values: T; send: (values: T) => void }> {
  declare read: T;
}
class Value<T> extends Hook<{ value: T; send?: () => void }> {
  declare read: T;
}

describe("a literal in a hook's props", () => {
  test("is what the hook is given", async () => {
    class Panel extends Component {
      n = 2;
      sized = this.use(Sized, () => ({ size: "s" }));
      chosen = this.use(Sized, (self) => ({ size: self.n > 1 ? "m" : "s" }));
      render() {
        return <p>{`${this.sized.size} ${this.chosen.size}`}</p>;
      }
    }
    const { container } = await getDOM(<Panel />);
    expect(container.textContent).toContain("s m");
  });

  test("compiles as it is written, and a wrong one does not", () => {
    // Never made: what is under test is that it compiles.
    class Compiles extends Component {
      listener = this.use(Listener, () => ({ on: "document", type: "keydown", run: (e) => void e.type }));
      beside = this.use(Sized, () => ({ size: "s", tags: ["x"], run: (n) => void n.toFixed() }));
      nested = this.use(Nested, () => ({ at: { side: "left" }, rows: [{ level: 1 }] }));
      leveled = this.use(Leveled, () => ({ level: 1, open: true }));
      given = this.use(Values<{ size: Size; name: string }>, () => ({
        values: { size: "s", name: "" },
        send: (values) => void values.name.length,
      }));

      // What a hook's type is read from is still read wide: "a" is a string that may change.
      wide = this.use(Value, () => ({ value: "a" }));
      text: string = this.wide.read;
      change() {
        this.wide.read = "b";
      }

      // With a parameter it is read as the literal, and a type argument says otherwise.
      narrow: Value<"a"> = this.use(Value, (_self) => ({ value: "a" }));
      said = this.use(Value<string>, (_self) => ({ value: "a" }));
      // The same beside a method that says `this`, and not beside another function.
      method: Value<"a"> = this.use(Value, () => ({
        value: "a",
        send() {
          void this;
        },
      }));
      arrow: Value<string> = this.use(Value, () => ({ value: "a", send: () => {} }));
      // The type arguments written out, as before the literals were asked for.
      two = this.use<Sized, { size: Size }>(Sized, () => ({ size: "s" }));
      three = this.use<Sized, { size: Size }, this>(Sized, () => ({ size: "s" }));

      // @ts-expect-error — not a size
      wrong = this.use(Sized, () => ({ size: "xl" }));
      // @ts-expect-error — not a side
      wrongNested = this.use(Nested, () => ({ at: { side: "up" } }));
      // @ts-expect-error — not a level
      wrongLevel = this.use(Leveled, () => ({ level: 3 }));
      // @ts-expect-error — no size at all
      missing = this.use(Sized, () => ({ tags: [] }));

      render() {
        return null;
      }
    }
    expect(Compiles).toBeDefined();
  });
});

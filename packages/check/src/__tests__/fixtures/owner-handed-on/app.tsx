import { Component, Hook, bootstrap, state } from "@ramonda/core";
import { Emitter } from "./emitter";

class Plain extends Hook<{ n: unknown; run?: unknown }> {}

function labelOf(owner: { tick: number }): string {
  return `#${owner.tick}`;
}
function labelOfDeclared({ tick }: { tick: number }): string {
  return `#${tick}`;
}
function pageOf(props: { page: number }): number {
  return props.page;
}
function pageOfDeclared({ page }: { page: number }): number {
  return page;
}
function readsRest(...all: unknown[]): number {
  return all.length;
}
function usesArguments(): number {
  // biome-ignore lint/complexity/noArguments: the shape under test
  return arguments.length;
}
function second(owner: { tick: number }, _b?: unknown): number {
  return owner.tick;
}
function readsThis(this: { tick: number }): number {
  return this.tick;
}
function holds(_value: unknown): number {
  return 0;
}
const fns = [labelOf];
class Holder {
  constructor(public owner: { tick: number }) {}
}
class Takes {
  constructor({ tick: _t }: { tick: number }) {}
}
class Empty {}

class Card extends Component<{ page: number }> {
  @state tick = 0;

  helper(): string {
    return labelOf(this);
  }

  // REPORTED — the owner or its props handed whole: to a parameter that takes it whole (`self`,
  // `this`, the props), to the library, to a rest parameter, to `arguments`, after a spread, inside
  // a literal (`.apply`'s array among them), through `.bind`, as `.call`'s `this`, to a constructor,
  // to a callee from an expression, and in an own method the callback calls.
  a1 = this.use(Plain, (self: Card) => ({ n: labelOf(self) }));
  a2 = this.use(Plain, () => ({ n: labelOf(this) }));
  a3 = this.use(Plain, (self: Card) => ({ n: pageOf(self.props) }));
  a4 = this.use(Plain, (self: Card) => ({ n: JSON.stringify(self.props) }));
  a5 = this.use(Plain, (self: Card) => ({ n: readsRest(self) }));
  a6 = this.use(Plain, (self: Card) => ({ n: (usesArguments as (...all: unknown[]) => number)(self) }));
  a7 = this.use(Plain, (self: Card) => ({ n: second(...([] as []), self) }));
  a8 = this.use(Plain, (self: Card) => ({ n: labelOf.apply(null, [self]) }));
  a9 = this.use(Plain, (self: Card) => ({ n: labelOf.bind(null, self)() }));
  a10 = this.use(Plain, (self: Card) => ({ n: readsThis.call(self) }));
  a11 = this.use(Plain, (self: Card) => ({ n: holds({ o: self }) }));
  a12 = this.use(Plain, (self: Card) => ({ n: new Holder(self) }));
  a13 = this.use(Plain, (self: Card) => ({ n: fns[0](self) }));
  a14 = this.use(Plain, (self: Card) => ({ n: self.helper() }));
  a15 = this.use(Plain, (self: Card) => ({ n: holds({ p: self.props }) }));
  // REPORTED — both, where one callback hands on twice.
  a16 = this.use(Plain, (self: Card) => ({ n: labelOf(self) + pageOf(self.props) }));

  // Not reported: a value handed on; handed lazily, inside a function in the bag; inside a function
  // the callback never calls.
  b1 = this.use(Plain, (self: Card) => ({ n: labelOf({ tick: self.tick }) }));
  // REPORTED since the thirteenth review: handed to any function — a signature that destructures what
  // it reads, a constructor's, or one that receives nothing — is refused.
  b2 = this.use(Plain, (self: Card) => ({ n: labelOfDeclared(self) }));
  b3 = this.use(Plain, (self: Card) => ({ n: pageOfDeclared(self.props) }));
  b4 = this.use(Plain, (self: Card) => ({ n: new Takes(self) }));
  // Not reported, lazy.
  b5 = this.use(Plain, (self: Card) => ({ n: 0, run: () => labelOf(self) }));
  // REPORTED, the ninth review: the owner spread outside the props; its props spread are values only.
  b6 = this.use(Plain, (self: Card) => ({ n: holds({ ...self }) + holds({ ...self.props }) }));
  // REPORTED since the thirteenth review: handed to a constructor that receives nothing.
  b7 = this.use(Plain, (self: Card) => ({ n: new (Empty as new (...all: unknown[]) => Empty)(self) }));
  // REPORTED — the seventh review: used whole anywhere off the closed list — chosen by `??` or `?:`,
  // held in an array, the source of a destructuring assignment; handed to a signature that takes the
  // props whole or an arrow field, whose reads are in its body; both in one call, each once.
  a17 = this.use(Plain, (self: Card) => ({ n: labelOf(self ?? null) }));
  a18 = this.use(Plain, (self: Card) => ({ n: labelOf(self.tick > 0 ? self : { tick: 0 }) }));
  a19 = this.use(Plain, (self: Card) => {
    const box = [self];
    return { n: labelOf(box[0]) };
  });
  a20 = this.use(Plain, (self: Card) => {
    let tick = 0;
    ({ tick } = self);
    return { n: tick };
  });
  a21 = this.use(Plain, (self: Card) => ({ n: viaProps(self) }));
  a22 = this.use(Plain, (self: Card) => ({ n: viaArrow(self) }));
  a23 = this.use(Plain, (self: Card) => ({ n: Object.is(self, self.props) }));
  // Not reported: lazy in an array or the markup of the bag; compared; `void`ed.
  b9 = this.use(Plain, (self: Card) => ({ n: 0, run: [() => labelOf(self)] }));
  b10 = this.use(Plain, (self: Card) => ({ n: 0, run: <button onclick={() => labelOf(self)}>x</button> }));
  b11 = this.use(Plain, (self: Card) => {
    void self;
    return { n: self === this ? 1 : 0 };
  });
  // Not reported: a value in the bag, as a context hands on its owner; at any depth.
  b12 = this.use(Plain, (self: Card) => ({ n: self, run: [self.props] }));
  // The eighth review. Not reported: a bag chosen by `?:`, or held in a `const` returned and used
  // nowhere else; an alias that is a `const`; a literal key. REPORTED since the thirteenth review: a
  // signature that names a getter; the owner as `this` of its own method, by `.call`, `.apply`, `.bind`.
  c1 = this.use(Plain, (self: Card) => (self.tick > 0 ? { n: 0, run: () => labelOf(self) } : { n: 1 }));
  c2 = this.use(Plain, (self: Card) => {
    const bag = { n: 0, run: () => labelOf(self) };
    return bag;
  });
  c3 = this.use(Plain, (self: Card) => ({ n: labelOfX(self) }));
  c4 = this.use(Plain, (self: Card) => ({ n: self.helper.call(self) + self.helper.apply(self, []) }));
  c5 = this.use(Plain, (self: Card) => ({ n: self.helper.bind(self)() }));
  c6 = this.use(Plain, (self: Card) => {
    const s = self;
    return { n: s.tick + self["tick"] };
  });
  // REPORTED — a bag local used elsewhere, whose function may then run; an alias in a `let`, which may
  // be written to; a key only known at run time, read or destructured.
  d1 = this.use(Plain, (self: Card) => {
    const bag = { n: 0, run: () => labelOf(self) };
    bag.run();
    return bag;
  });
  d2 = this.use(Plain, (self: Card) => {
    let s = self;
    s = self;
    return { n: s.tick };
  });
  d3 = this.use(Plain, (self: Card) => ({ n: self[keyName] }));
  d4 = this.use(Plain, (self: Card) => {
    const { [keyName]: v } = self;
    return { n: v };
  });
  // REPORTED — the ninth review: a method bound and handed on; a rest copy handed on whole; a key only
  // known at run time beside a signal, in a local and in the parameter; under `props`, in a local and
  // in a helper's signature.
  e1 = this.use(Plain, (self: Card) => ({ n: holds(self.helper.bind(self)) }));
  e2 = this.use(Plain, (self: Card) => {
    const { ...all } = self;
    return { n: holds(all) };
  });
  e3 = this.use(Plain, (self: Card) => {
    const { tick, [keyName]: v } = self;
    return { n: v, run: tick };
  });
  e4 = this.use(Plain, ({ [keyName]: v, props }: Card) => ({ n: props.page, run: v }));
  e5 = this.use(Plain, (self: Card) => {
    const {
      props: { [propKey]: v },
    } = self;
    return { n: v };
  });
  e6 = this.use(Plain, (self: Card) => ({ n: byKey(self) }));
  // REPORTED — the tenth review: the props to a signature with a key only known at run time; the owner
  // to one that also reads `arguments`.
  g1 = this.use(Plain, (self: Card) => ({ n: pick(self.props) }));
  g2 = this.use(Plain, (self: Card) => ({ n: labelArgs(self) }));
  // REPORTED — the eleventh review: a signature that takes a rest copy; a helper in a `let` or a field,
  // either of which may be written to; a call through the owner to a function no member of it declares;
  // a signature naming a plain field that holds functions; a default and a computed key in a local
  // destructure, beside a signal.
  h1 = this.use(Plain, (self: Card) => ({ n: restSig(self) }));
  h2 = this.use(Plain, (self: Card) => ({ n: letHelper(self) }));
  h3 = this.use(Plain, (self: Card) => ({ n: helpers.take(self) }));
  h4 = this.use(Plain, (self: Card) => ({ n: self.tools.run() + self.made.read() }));
  h5 = this.use(Plain, (self: Card) => ({ n: takesTools(self) + takesMade(self) }));
  h6 = this.use(Plain, (self: Card) => {
    const { tick, n2 = labelOf(self) } = self as Card & { n2?: string };
    return { n: tick, run: n2 };
  });
  h7 = this.use(Plain, (self: Card) => {
    const { tick, [labelOf(self)]: v } = self as Card & Record<string, unknown>;
    return { n: tick, run: v };
  });
  // Not reported: the language's own member called through a plain field. REPORTED since the
  // thirteenth review: a helper in a `const` or a `readonly` field, and a signature naming a plain field
  // that holds a value — handed the owner, as any function is.
  i1 = this.use(Plain, (self: Card) => ({ n: helpers.fixed(self) + constHelper(self) }));
  i2 = this.use(Plain, (self: Card) => ({ n: self.cache.get("a") ?? self.label.toUpperCase() }));
  i3 = this.use(Plain, (self: Card) => ({ n: takesLabel(self) }));
  // REPORTED — the twelfth review: a helper held in an object or a method of another class, either of
  // which may be written over; a function a plain field holds, called through a destructured name or a
  // `const`; the owner spread into markup handed on; a method of an installed package.
  j1 = this.use(Plain, (self: Card) => ({ n: objHelpers.labelOf(self) + util.labelOf(self) }));
  j2 = this.use(Plain, ({ tools }: Card) => ({ n: tools.run() }));
  j3 = this.use(Plain, (self: Card) => {
    const t = self.tools;
    return { n: t.run() };
  });
  j4 = this.use(Plain, (self: Card) => ({ n: holds(<div {...self} />) }));
  j5 = this.use(Plain, (self: Card) => ({ n: self.bus.emit() }));
  // REPORTED — the thirteenth review: a member called off the owner, or off a name a destructure took,
  // that holds a function from elsewhere; `.call` on a member, whatever `this` it passes, a static twin's
  // too; `==`, which runs `toString`; an array spread, which runs the iterator.
  n1 = this.use(Plain, (self: Card) => {
    const { runner } = self;
    return { n: self.fmt() + runner() };
  });
  n2 = this.use(Plain, (self: Card) => ({ n: self.runner.call(null) + self.twin.call(self) }));
  n3 = this.use(Plain, (self: Card) => ({ n: self == ("0" as unknown) }));
  n4 = this.use(Plain, (self: Card) => ({ n: [...(self as unknown as number[])] }));
  // Not reported: the language's own method on a `@state` typed `any`.
  o1 = this.use(Plain, (self: Card) => ({ n: self.data.map((x: { id: number }) => x.id) }));
  // biome-ignore lint/suspicious/noExplicitAny: the shape under test
  @state data: any = [];
  fmt = externalHelper;
  runner = makeRunner();
  twin = makeRunner();
  static twin(): void {}
  bus = new Emitter();
  tools = { run: () => this.tick };
  made = makeReader(this);
  cache = new Map<string, number>();
  label = "x";
  set x(_v: number) {}
  get x(): number {
    return 1;
  }
  arrowTick = () => this.tick;
  b8 = this.use(Plain, (self: Card) => {
    const later = () => labelOf(self);
    void later;
    return { n: 0 };
  });

  render() {
    return <p>{this.tick}</p>;
  }
}

// REPORTED — the twelfth review: `.call(self)` on a name a subclass holds in a field, not the base's
// method.
class SubCard extends Card {
  override helper = externalHelper;
  j6 = this.use(Plain, (self: SubCard) => ({ n: self.helper.call(self) }));
}

bootstrap(<Card page={1} />, null);
bootstrap(<SubCard page={1} />, null);

function viaProps({ props }: { props: { page: number } }): number {
  return props.page;
}
function viaArrow({ arrowTick }: { arrowTick: () => number }): number {
  return arrowTick();
}
function labelOfX({ x }: { x: number }): string {
  return `#${x}`;
}
const keyName = "tick" as "tick" | "x";
const propKey: "page" = "page";
function byKey({ props: { [propKey]: v } }: { props: { page: number } }): number {
  return v;
}
function pick({ [propKey]: v }: { page: number }): number {
  return v;
}
function labelArgs({ tick }: { tick: number }): number {
  // biome-ignore lint/complexity/noArguments: the shape under test
  return tick + arguments.length;
}
function restSig({ ...all }: { tick: number }): number {
  return all.tick;
}
let letHelper = ({ tick }: { tick: number }): number => tick;
letHelper = ({ tick }: { tick: number }): number => tick + 1;
const constHelper = ({ tick }: { tick: number }): number => tick;
class Helpers {
  take = ({ tick }: { tick: number }): number => tick;
  readonly fixed = ({ tick }: { tick: number }): number => tick;
}
const helpers = new Helpers();
function makeReader(owner: { tick: number }): { read(): number } {
  return { read: () => owner.tick };
}
function takesTools({ tools }: { tools: { run(): number } }): number {
  return tools.run();
}
function takesMade({ made }: { made: { read(): number } }): number {
  return made.read();
}
function takesLabel({ label }: { label: string }): string {
  return label;
}
const objHelpers = { labelOf: ({ tick }: { tick: number }): number => tick };
objHelpers.labelOf = (s: { tick: number }): number => s.tick;
class Util {
  labelOf({ tick }: { tick: number }): number {
    return tick;
  }
}
const util = new Util();
function externalHelper(this: { tick: number }): string {
  return `#${this.tick}`;
}
function makeRunner(): () => number {
  return () => 0;
}

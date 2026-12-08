import { Component, Hook, bootstrap, state } from "@ramonda/core";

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

  // Not reported: a value handed on; a signature that destructures what it reads, a constructor's
  // too; handed lazily, inside a function in the bag; a spread; nothing receives it; inside a
  // function the callback never calls.
  b1 = this.use(Plain, (self: Card) => ({ n: labelOf({ tick: self.tick }) }));
  b2 = this.use(Plain, (self: Card) => ({ n: labelOfDeclared(self) }));
  b3 = this.use(Plain, (self: Card) => ({ n: pageOfDeclared(self.props) }));
  b4 = this.use(Plain, (self: Card) => ({ n: new Takes(self) }));
  b5 = this.use(Plain, (self: Card) => ({ n: 0, run: () => labelOf(self) }));
  b6 = this.use(Plain, (self: Card) => ({ n: holds({ ...self }) + holds({ ...self.props }) }));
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

bootstrap(<Card page={1} />, null);

function viaProps({ props }: { props: { page: number } }): number {
  return props.page;
}
function viaArrow({ arrowTick }: { arrowTick: () => number }): number {
  return arrowTick();
}

import { Component, Hook, bootstrap, state } from "@ramonda/core";

class Plain extends Hook<{ n: unknown; run?: () => unknown }> {}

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

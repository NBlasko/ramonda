import { describe, expect, test } from "vitest";
import { stepsSoFar } from "../rules/steps";
import { project } from "./projectInAFolder";

/**
 * Markup that shows under a condition. One the app cannot settle, a user that comes from the server, may show at any
 * moment, so what is wrong then is wrong. One that rests on a prop is settled by what the tag writes.
 */
const HEAD = `import { Component, Hook, bootstrap, list, state, createContext, compute, watchProp, created } from "@ramonda/core";
  type Props = { children?: any; href?: string; kind?: string; on?: boolean; items?: any[]; [key: string]: any };
  class Inner extends Component<Props> { render() { return this.props.href ? <a /> : <p />; } }
  class Kid extends Component<Props> { render() { return <div>{this.props.children}</div>; } }
  class Toggle extends Hook<any> { @state on: any = false; set(value: any) { this.on = value; } }
  class Only extends Component<Props> { render() { return this.props.href ? <a /> : null; } }
  class Boxed extends Component<Props> { render() { return this.props.on ? <div>{this.props.children}</div> : null; } }
  declare const load: () => Promise<any>; declare const other: any; const LINKS = ['/a', '/b'];`;

/** The findings about a component `Box` with these members, where it is written in `<a>`. */
function inALink(members: string, tag = "<Box />", more = ""): string[] {
  const run = project(
    {
      "app.tsx": `${HEAD} ${more}
      class Box extends Component<Props> { ${members} }
      class App extends Component<Props> { @state url = ""; @state on = false; render() { return <a href="/">${tag}</a>; } }
      bootstrap(<App />, null);`,
    },
    { strict: true },
  );
  return run.findings["interactive-inside-interactive"].map((one) => `${one.tag} of ${one.givenBy}`);
}

const LINK = ["a of Box"];

describe("a link that shows when data of the component's own says so", () => {
  test.each([
    ["a field", "@state user: any; render() { return this.user ? <a /> : <button />; }"],
    ["a field, the other way round", "@state user: any; render() { return !this.user ? <p /> : <a />; }"],
    ["beside other markup", "@state user: any; render() { return <p>{this.user && <a />}</p>; }"],
    ["a fallback", "@state user: any; render() { return this.user || <a />; }"],
    ["an early return", "@state user: any; render() { if (!this.user) return <p />; return <a />; }"],
    ["else", "@state user: any; render() { if (this.user) { return <p />; } else { return <a />; } }"],
    [
      "a switch",
      "@state kind = ''; render() { switch (this.kind) { case 'a': return <a />; default: return <p />; } }",
    ],
    [
      "a default",
      "@state kind = ''; render() { switch (this.kind) { case 'a': return <p />; default: return <a />; } }",
    ],
    ["a comparison", "@state rows: any[] = []; render() { return this.rows.length > 3 ? <a /> : <p />; }"],
    ["a call on it", "@state rows: any[] = []; render() { return this.rows.some((one) => one.on) ? <a /> : <p />; }"],
    [
      "a getter",
      "@state user: any; get isIn() { return this.user !== undefined; } render() { return this.isIn ? <a /> : <p />; }",
    ],
    [
      "a compute",
      "@state user: any; @compute isIn() { return this.user?.id; } render() { return this.isIn() ? <a /> : <p />; }",
    ],
    ["a constant", "@state user: any; render() { const isIn = !!this.user; return isIn ? <a /> : <p />; }"],
    ["taken out of this", "@state user: any; render() { const { user } = this; return user ? <a /> : <p />; }"],
    [
      "an answer it waits for",
      "user: any; async go() { this.user = await load(); } render() { return this.user ? <a /> : <p />; }",
    ],
    [
      "an event it hears",
      "@state text = ''; onInput(event: any) { this.text = event.target.value; } render() { return this.text ? <a /> : <p />; }",
    ],
    ["a row", "@state rows: any[] = []; render() { return this.rows.map((one) => (one.href ? <a /> : <p />)); }"],
    [
      "a row taken apart",
      "@state rows: any[] = []; row({ href }: any) { return href ? <a /> : <p />; } render() { return list(this.rows, this.row); }",
    ],
    [
      "an answer to a question about a prop",
      "@state user: any; go() { load(this.props.id).then((user) => { this.user = user; }); } render() { return this.user ? <a /> : <p />; }",
    ],
    [
      "a method that is given data",
      "@state user: any; go() { load().then((one) => this.set(one)); } set(one: any) { this.user = one; } render() { return this.user ? <a /> : <p />; }",
    ],
    [
      "a field that is written while another is",
      "@state user: any; go() { if (!this.user) this.user = 1; } render() { return this.user ? <a /> : <p />; }",
    ],
    [
      "what comes after a return that may not come",
      "@state user: any; render() { if (this.user) { if (this.props.on) return <span />; } return <a />; }",
    ],
    [
      "what comes after a statement that leaves nowhere",
      "render() { if (this.props.on) { console.log(1); } return this.k ? <a /> : <p />; } @state k = 1;",
    ],
    [
      "a toggle in a render that has props",
      "@state on = false; toggle() { this.on = !this.on; } render() { return <div title={this.props.title}><button onclick={this.toggle} />{this.on && <a />}</div>; }",
    ],
    [
      "a handler written in the render",
      "@state on = false; render() { return <div title={this.props.title}><button onclick={() => { this.on = true; }} />{this.on && <a />}</div>; }",
    ],
    [
      "an event, of which the app is told",
      "@state text = ''; onInput(event: any) { this.text = event.target.value; this.props.onchange?.(this.text); } render() { return this.text ? <a /> : <p />; }",
    ],
    [
      "an answer to what a prop asks",
      "@state user: any; @created async go() { this.user = await load(this.props.id); } render() { return this.user ? <a /> : <p />; }",
    ],
    [
      "a list it fills",
      "@state rows: any[] = []; add(one: any) { this.rows.push(one); } render() { return this.rows.length > 0 ? <a /> : <p />; }",
    ],
    [
      "an answer a method of its own asks for",
      "@state user: any; @created async go() { this.user = await this.ask(this.props.id); } ask(id: any) { return load(); } render() { return this.user ? <a /> : <p />; }",
    ],
    ["rows of a constant list", "render() { return <nav>{LINKS.map((one) => <a key={one} />)}</nav>; }"],
    [
      "the same through list",
      "row(one: any) { return <a key={one} />; } render() { return <nav>{list(LINKS, this.row)}</nav>; }",
    ],
    ["rows of a list written there", "render() { return <nav>{['/a', '/b'].map((one) => <a key={one} />)}</nav>; }"],
    [
      "`null` after `undefined`",
      "@state user: any; render() { if (this.user === undefined) return <p />; if (this.user === null) return <a />; return <b />; }",
    ],
    [
      "a hook it sets on its own",
      "t = this.use(Toggle); go() { this.t.set(true); } render() { return this.t.on ? <a /> : <p>{this.props.title}</p>; }",
    ],
    [
      "props shown under names and in words",
      "@state on = false; go() { this.on = !this.on; } render() { const { title, label = 'x' } = this.props; const text = `${title}: ${label}`; return <div title={text}>{label}<button onclick={this.go} />{this.on && <a />}</div>; }",
    ],
    [
      "a prop that shows what does nothing",
      "@state on = false; go() { this.on = !this.on; } render() { return <div>{this.props.title && <h2>{this.props.title}</h2>}<button onclick={this.go} />{this.on && <a />}</div>; }",
    ],
    [
      "props handed to a component beside",
      "@state on = false; go() { this.on = !this.on; } render() { return <div><Kid rows={this.props.items} /><button onclick={this.go} />{this.on && <a />}</div>; }",
    ],
    [
      "a row beside other markup",
      "@state rows: any[] = []; render() { return <><p />{this.rows.map((one) => <a key={one.id} />)}</>; }",
    ],
    ["a fallback for nothing at all", "@state user: any; render() { return this.user ?? <a />; }"],
    ["a private field", "#user: any; go() { this.#user = 1; } render() { return this.#user ? <a /> : <p />; }"],
  ])("%s", (_, members) => {
    expect(inALink(members)).toEqual(LINK);
  });

  test("and a hook of the app's own that holds it", () => {
    const more = "class Session extends Hook { @state user: any; }";
    const box = "session = this.use(Session); render() { return this.session.user ? <a /> : <p />; }";
    expect(inALink(box, "<Box />", more)).toEqual(LINK);
  });

  test("and a base class of the app's own that does", () => {
    const run = project({
      "app.tsx": `${HEAD}
        class Base extends Component<Props> { @state user: any; render(): any { return null; } }
        class Box extends Base { render() { return this.user ? <a /> : <p />; } }
        class App extends Component { render() { return <a href="/"><Box /></a>; } }
        bootstrap(<App />, null);`,
    });
    expect(run.findings["interactive-inside-interactive"]).toHaveLength(1);
  });
});

test("a class whose methods call each other many times is read in few steps", () => {
  const depth = 14;
  const box = `@state user: any;
    ${Array.from({ length: depth }, (_, at) => `is${at}(): boolean { return this.is${at + 1}() || !this.is${at + 1}(); }`).join("\n")}
    is${depth}(): boolean { return this.user === 1; }
    render() { return <>{this.props.on && this.is0() ? "yes" : "no"}{this.user ? <a /> : <p />}</>; }`;
  const before = stepsSoFar();
  expect(inALink(box)).toEqual(LINK);
  // 21, and 32773 where what a method does is not kept.
  expect(stepsSoFar() - before).toBeLessThan(100);
});

/** The app has a word in each of these that is not on the tag as a test, so it may well have made it right. */
describe("nothing is claimed where the app has a say that is not read", () => {
  test.each([
    ["a sum over a prop", "render() { return (this.props.items ?? []).length > 3 ? <a /> : <p />; }"],
    ["a field filled from a prop", "@state on = this.props.on; render() { return this.on ? <a /> : <p />; }"],
    [
      "a field written from a prop",
      "@state on = false; go() { this.on = this.props.on === true; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "data and a prop",
      "@state user: any; render() { return this.user || this.props.on ? <p /> : this.other ? <a /> : <p />; } other = this.props.href;",
    ],
    [
      "a method that takes the props",
      "is(props: any) { return props.on; } render() { return this.is(this.props) ? <a /> : <p />; }",
    ],
    ["a function of another file", "render() { return other(this.props) ? <a /> : <p />; }"],
    ["the component handed out", "render() { return other(this) ? <a /> : <p />; }"],
    ["what an installed base has", "render() { return (this as any).inherited ? <a /> : <p />; }"],
    ["a row of a prop", "render() { return (this.props.items ?? []).map((one) => (one.href ? <a /> : <p />)); }"],
    ["a loop", "render() { for (const one of this.props.items ?? []) { if (one.on) return <a />; } return <p />; }"],
    [
      "what comes after a loop over a prop",
      "render() { for (const one of this.props.items ?? []) { if (one.on) return <p />; } return this.on ? <a /> : <p />; } @state on = 1;",
    ],
    [
      "a break out of a case",
      "render() { switch (this.props.kind) { case undefined: { if ((this.props.items ?? []).length) break; return <a />; } } return <p />; }",
    ],
    [
      "a field that follows a prop",
      "@state on = false; @watchProp((props: any) => props.on) sync(next: any) { this.on = next; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "one written when a prop changes",
      "@state on = false; @watchProp((props: any) => props.on) sync() { this.on = true; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a method that is given a prop",
      "@state on = false; @created go() { this.set(this.props.on); } set(on: any) { this.on = on; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "one that takes it apart",
      "@state on = false; @created go() { this.set(this.props); } set({ on }: any) { this.on = on; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a constructor that takes them apart",
      "on: any; constructor({ on }: any) { super({} as any); this.on = on; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "each item of a prop",
      "@state on = false; go() { this.props.items!.forEach((one) => { this.on = one.on; }); } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "one written for each item of a prop",
      "@state on = false; go() { this.props.items!.forEach(() => { this.on = true; }); } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "one written while a sum over a prop holds",
      "@state on = false; go() { if ((this.props.items ?? []).length > 2) this.on = true; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a field its method fills when a prop holds, and calls itself",
      "@state on = false; @created start() { if (this.props.href) this.go(); } go() { this.on = true; setTimeout(() => this.go(), 100); } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "the same in an arrow",
      "@state on = false; @created start() { if (this.props.href) this.go(); } go = () => { this.on = true; }; render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a handler given when a prop holds",
      "@state on = false; go() { this.on = true; } render() { return this.on ? <a /> : <p onclick={this.props.href ? this.go : undefined} />; }",
    ],
    [
      "a button shown when a prop holds",
      "@state on = false; go() { this.on = true; } render() { return <div>{this.props.href && <button onclick={this.go} />}{this.on && <a />}</div>; }",
    ],
    [
      "a button after a return when a prop does not",
      "@state on = false; go() { this.on = true; } render() { if (!this.props.href) return <p />; return <div><button onclick={this.go} />{this.on && <a />}</div>; }",
    ],
    [
      "a button shown by a getter over a prop",
      "@state on = false; get may() { return this.props.href; } go() { this.on = true; } render() { return <div>{this.may && <button onclick={this.go} />}{this.on && <a />}</div>; }",
    ],
    [
      "a button shown by a name taken from the props",
      "@state on = false; go() { this.on = true; } render() { const { may } = this.props; return <div>{may && <button onclick={this.go} />}{this.on && <a />}</div>; }",
    ],
    [
      "a button for each item of a prop",
      "@state on = false; go() { this.on = true; } render() { return <div>{this.props.items!.map((one) => <button key={one} onclick={this.go} />)}{this.on && <a />}</div>; }",
    ],
    [
      "a default over a prop",
      "@state on = false; @created go() { switch (this.props.kind) { case undefined: break; default: this.on = true; } } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "an else that leaves",
      "@state on = false; @created go() { if (this.props.href) { load(); } else { return; } this.on = true; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a list filled from a prop",
      "@state rows: any[] = []; @created go() { this.rows.push(...this.props.items!); } render() { return this.rows.length > 0 ? <a /> : <p />; }",
    ],
    [
      "a part of a field",
      "@state user: any = {}; @created go() { this.user.on = this.props.on; } render() { return this.user.on ? <a /> : <p />; }",
    ],
    [
      "a setter given a prop",
      "@state user: any; set u(v: any) { this.user = v; } @created go() { this.u = this.props.on; } render() { return this.user ? <a /> : <p />; }",
    ],
    [
      "what a function of the app's answers",
      "@state user: any; @created async go() { this.user = await this.props.load?.(); } render() { return this.user ? <a /> : <p />; }",
    ],
    [
      "the same in then",
      "@state user: any; @created go() { this.props.load?.().then((one: any) => { this.user = one; }); } render() { return this.user ? <a /> : <p />; }",
    ],
    [
      "the app handed a function that writes it",
      "@state user: any; @created go() { this.props.load?.((one: any) => { this.user = one; }); } render() { return this.user ? <a /> : <p />; }",
    ],
    [
      "a limit it only compares with",
      "@state rows: any[] = []; limit = 3; add() { if (this.rows.length < this.limit) this.rows.push(1); } render() { return this.limit > 5 ? <a /> : <p />; }",
    ],
    [
      "two constants that name each other",
      "render() { const x: any = y; const y: any = x; return x ? <a /> : <p />; }",
    ],
    [
      "a case that breaks when a prop holds",
      "render() { switch (this.props.kind) { case 'x': return <p />; default: if (this.props.on) break; return <b />; } return <a />; }",
    ],
    [
      "fields filled together from the props",
      "@state on = false; @created go() { Object.assign(this, { on: this.props.on }); } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a second name for the component",
      "@state on = false; @created go() { const self = this; self.on = self.props.on; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "fields filled by a key",
      "@state on = false; @created go() { for (const key of ['on']) (this as any)[key] = this.props[key]; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a method of its own that is waited for",
      "@state on = false; @created async go() { await this.set(this.props.on); } async set(on: any) { this.on = on; } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a promise of a prop",
      "@state on: any; @created async go() { this.on = await Promise.resolve(this.props.on); } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a handler under a name",
      "@state on = false; render() { const open = () => { this.on = true; }; return <div>{this.props.edit && <button onclick={open} />}{this.on && <a />}</div>; }",
    ],
    [
      "a callback for a child that a prop lets call it",
      "@state on = false; pick() { this.on = true; } render() { return <div><Kid pick={this.pick} may={this.props.may} />{this.on && <a />}</div>; }",
    ],
    [
      "a button in a panel that a prop opens",
      "@state on = false; pick() { this.on = true; } render() { return <div><Kid open={this.props.may}><button onclick={this.pick} /></Kid>{this.on && <a />}</div>; }",
    ],
    [
      "a button that a prop turns off",
      "@state on = false; pick() { this.on = true; } render() { return <div><button disabled={!this.props.may} onclick={this.pick} />{this.on && <a />}</div>; }",
    ],
    [
      "what the other branch rules out",
      "@state url = ''; render() { return this.url ? <p /> : <Inner href={this.url} />; }",
    ],
    [
      "a handler that uses a name taken from the props",
      "@state on = false; render() { const { value } = this.props; return <div><button onclick={() => { this.on = value; }} />{this.on && <a />}</div>; }",
    ],
    [
      "one that asks a name taken from the props",
      "@state on = false; render() { const { may } = this.props; return <div><button onclick={() => { if (may) this.on = true; }} />{this.on && <a />}</div>; }",
    ],
    [
      "a button in a getter that a prop shows",
      "@state on = false; go() { this.on = true; } get bar() { return <button onclick={this.go} />; } render() { return <div>{this.props.edit && this.bar}{this.on && <a />}</div>; }",
    ],
    [
      "a hook it sets from a prop",
      "t = this.use(Toggle); @created go() { this.t.set(this.props.on); } render() { return this.t.on ? <a /> : <p />; }",
    ],
    [
      "a field of a hook it writes from a prop",
      "t = this.use(Toggle); @created go() { this.t.on = this.props.on; } render() { return this.t.on ? <a /> : <p />; }",
    ],
    [
      "a hook it sets when a prop changes",
      "t = this.use(Toggle); @watchProp((props: any) => props.on) go(on: any) { this.t.set(on); } render() { return this.t.on ? <a /> : <p />; }",
    ],
    [
      "a word that never changes",
      "kind = 'button'; label() { return this.kind.toUpperCase(); } render() { return this.kind === 'link' ? <a /> : <p>{this.label()}</p>; }",
    ],
    [
      "a list that never changes",
      "links = ['/a']; count() { return this.links.map((one) => one).length; } render() { return this.links.length > 4 ? <a /> : <p>{this.count()}</p>; }",
    ],
    [
      "the component handed to what is waited for",
      "@state on = false; @created async go() { await other(this); } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a name for what this holds, against this",
      "@state url = ''; render() { const { url } = this; return url ? <p /> : <Inner href={this.url} />; }",
    ],
    [
      "a getter against what it reads",
      "@state url = ''; get isEmpty() { return !this.url; } render() { return this.isEmpty ? <Inner href={this.url} /> : <p />; }",
    ],
    ["a constant that says no", "render() { return false ? <a /> : <p />; }"],
    [
      "a field set in the constructor",
      "on: any; constructor(props: any) { super(props); this.on = props.on; } render() { return this.on ? <a /> : <p />; }",
    ],
  ])("%s", (_, members) => {
    expect(inALink(members)).toEqual([]);
  });

  /** A component asks a context whether it stands in a link, and gives a span there. */
  test("a context, straight and through a hook", () => {
    const context = "const [Inside, InsideConsumer] = createContext<any>();";
    const straight = "inside = this.use(InsideConsumer); render() { return this.inside.on ? <span /> : <a />; }";
    expect(inALink(straight, "<Box />", context)).toEqual([]);
    const hook = `${context} class Where extends Hook { inside: any = this.use(InsideConsumer); get on() { return this.inside.on; } }`;
    const through = "where = this.use(Where); render() { return this.where.on ? <span /> : <a />; }";
    expect(inALink(through, "<Box />", hook)).toEqual([]);
  });

  test("a context two hooks away, and one a base class of a hook asks", () => {
    const context = `const [Inside, InsideConsumer] = createContext<any>();
      class Where extends Hook { inside: any = this.use(InsideConsumer); get on() { return this.inside.on; } }
      class Outer extends Hook { where = this.use(Where); get on() { return this.where.on; } }
      class Same extends Where {}`;
    for (const hook of ["Outer", "Same"]) {
      const box = `where = this.use(${hook}); render() { return this.where.on ? <span /> : <a />; }`;
      expect(inALink(box, "<Box />", context)).toEqual([]);
    }
  });

  test("a condition that is not read, handed to another component", () => {
    const more = `const [Inside, InsideConsumer] = createContext<any>();
      class Asks extends Component<Props> { render() { return this.props.on ? <a /> : <p />; } }`;
    const box = "render() { return <Asks on={(this.props.items ?? []).length > 3} />; }";
    expect(inALink(box, "<Box />", more)).toEqual([]);
    const asks =
      'inside: any = this.use(InsideConsumer); render() { return <Asks on={this.inside.on ? undefined : "/x"} />; }';
    expect(inALink(asks, "<Box />", more)).toEqual([]);
    const isThere = "url(): string { return other(this.props); } render() { return <Asks on={this.url()} />; }";
    expect(inALink(isThere, "<Box />", more)).toEqual(LINK);
  });

  test("a query that a prop turns on", () => {
    const run = (options: string) =>
      project({
        "node_modules/@ramonda/query/package.json": '{ "name": "@ramonda/query", "types": "index.d.ts" }',
        "node_modules/@ramonda/query/index.d.ts":
          "export declare class Query { data: any; constructor(owner: any, props: any); }",
        "app.tsx": `${HEAD} import { Query } from "@ramonda/query";
          class Box extends Component<Props> {
            user: any = this.use(Query, (self: any) => (${options})); render() { return this.user.data ? <a /> : <p />; } }
          class App extends Component { render() { return <a><Box /></a>; } }
          bootstrap(<App />, null);`,
      }).findings["interactive-inside-interactive"].length;
    expect(run('{ key: ["user", self.props.id], fetch: () => load() }')).toBe(1);
    expect(run('{ key: ["user"], enabled: self.props.on === true, fetch: load }')).toBe(0);
    expect(run('{ key: ["user"], ...self.props.query }')).toBe(0);
    expect(run('{ key: ["user"], fetch: load, initialData: self.props.user }')).toBe(0);
    expect(run('{ key: ["user"], fetch: load, placeholderData: self.props.user }')).toBe(0);
    expect(run('{ key: ["user"], fetch: () => self.props.load() }')).toBe(0);
    expect(run('{ key: ["user"], fetch: self.props.load }')).toBe(0);
    expect(run('{ key: ["user"], fetch: () => other(self.props.id) }')).toBe(1);
    expect(run("{ key: [], ...((enabled) => ({ enabled }))(self.props.on) }")).toBe(0);
  });

  test("a hook given a prop", () => {
    const more = "class Session extends Hook<any> { @state user: any; }";
    const box =
      "session = this.use(Session, (self: any) => ({ on: self.props.on })); render() { return this.session.user ? <a /> : <p />; }";
    expect(inALink(box, "<Box />", more)).toEqual([]);
  });
});

describe("a link that shows when a prop says so", () => {
  const byHref = "render() { return this.props.href ? <a /> : <button />; }";
  test.each([
    ["written", '<Box href="/x" />', LINK],
    ["written without a value", "<Box href />", LINK],
    ["written as a template", "<Box href={`/users/${this.url}`} />", LINK],
    ["given a field of the app's", "<Box href={this.url} />", LINK],
    ["handed on from the app's own props", "<Box href={this.props.url} />", LINK],
    ["not written", "<Box />", []],
    ["written empty", '<Box href="" />', []],
    ["written as undefined", "<Box href={undefined} />", []],
    ["under a spread", "<Box {...other} />", []],
    ["written before a spread", '<Box href="/x" {...other} />', []],
    ["written after a spread", '<Box {...other} href="/x" />', LINK],
  ])("%s", (_, tag, found) => {
    expect(inALink(byHref, tag as string)).toEqual(found);
  });

  test.each([
    ["a kind that is this one", '<Box kind="link" />', LINK],
    ["in braces", '<Box kind={"link"} />', LINK],
    ["a kind that is another", '<Box kind="button" />', []],
    ["no kind", "<Box />", []],
    ["a kind that is not read", "<Box kind={this.url} />", []],
  ])("%s", (_, tag, found) => {
    const members = [
      'render() { return this.props.kind === "link" ? <a /> : <button />; }',
      'render() { const { kind } = this.props; if (kind !== "link") return <button />; return <a />; }',
      'render() { switch (this.props.kind) { case "link": return <a />; default: return <button />; } }',
    ];
    for (const one of members) expect(inALink(one, tag as string)).toEqual(found);
  });

  test("a prop that is not given, asked about in words", () => {
    const box = "render() { return this.props.href === undefined ? <p /> : <a />; }";
    expect([inALink(box), inALink(box, '<Box href="/x" />')]).toEqual([[], LINK]);
  });

  test("two props, and each has to hold", () => {
    const box = "render() { return this.props.href && !this.props.on ? <a /> : <p />; }";
    expect(inALink(box, '<Box href="/x" />')).toEqual(LINK);
    expect(inALink(box, '<Box href="/x" on />')).toEqual([]);
  });

  test("a prop and data of its own", () => {
    const box = "@state user: any; render() { return this.user && this.props.href ? <a /> : <p />; }";
    expect(inALink(box, '<Box href="/x" />')).toEqual(LINK);
    expect(inALink(box)).toEqual([]);
  });

  test("rows of a list it is given", () => {
    const boxes = [
      "render() { return <><p />{this.props.items?.map((one) => <a key={one} />)}</>; }",
      "render() { return <nav>{[...(this.props.items ?? [])].map((one) => <a key={one} />)}</nav>; }",
      "render() { return <nav>{Object.keys(this.props.items ?? {}).map((one) => <a key={one} />)}</nav>; }",
      "render() { return <nav>{(this.props.items ?? []).filter((one) => one).map((one) => <a key={one} />)}</nav>; }",
      "row(one: any) { return <li><a href={one} /></li>; } render() { return <ul>{list(this.props.items!, this.row)}</ul>; }",
    ];
    for (const box of boxes) {
      expect(inALink(box, "<Box items={this.props.items} />")).toEqual(LINK);
      expect(inALink(box, "<Box items={[1, 2]} />")).toEqual(LINK);
      expect(inALink(box)).toEqual([]);
      expect(inALink(box, "<Box items={[]} />")).toEqual([]);
    }
  });

  test("`null` is not `undefined`, and `==` is not `===`", () => {
    const missing = "render() { return this.props.href === undefined ? <a /> : <p />; }";
    expect(inALink(missing, "<Box href={null} />")).toEqual([]);
    expect(inALink("render() { return this.props.n == 1 ? <p /> : <a />; }", '<Box n="1" />')).toEqual([]);
  });

  test("an address that may be empty", () => {
    expect(inALink(byHref, '<Box href={this.props.on ? "/x" : ""} />')).toEqual([]);
    expect(inALink(byHref, '<Box href={this.props.may ? "" : this.url} />')).toEqual([]);
    expect(inALink(byHref, '<Box href={this.props.url ?? ""} />')).toEqual([]);
  });

  test("a tag that stands under a condition of its own", () => {
    expect(inALink(byHref, "{this.props.url ? null : <Box href={this.props.url} />}")).toEqual([]);
    expect(inALink(byHref, "{this.on ? null : <Box href={this.on} />}")).toEqual([]);
    expect(inALink(byHref, "{this.props.url && <Box href={this.props.url} />}")).toEqual(LINK);
    expect(inALink(byHref, "{this.url && <Box href={this.url} />}")).toEqual(LINK);
  });

  test("a return that only some of it reaches", () => {
    const box = "render() { if (this.props.href) { if (this.props.on) return <span />; } return <a />; }";
    expect(inALink(box, '<Box href="/x" on />')).toEqual([]);
  });

  test("a `let`, which may hold something else by then", () => {
    const box =
      "render() { let { href } = this.props; if (this.props.on) href = undefined; return href ? <a /> : <p />; }";
    expect(inALink(box, '<Box href="/x" on />')).toEqual([]);
  });

  test("`??` asks whether it is given, and not what it is", () => {
    const box = "render() { return this.props.label ?? <a />; }";
    expect(inALink(box)).toEqual(LINK);
    expect(inALink(box, '<Box label="" />')).toEqual([]);
    expect(inALink(box, "<Box label={0} />")).toEqual([]);
  });

  test("a way that nothing leads to", () => {
    const box = "render() { if (this.props.href) return <p />; return this.props.href ? <a /> : <b />; }";
    expect(inALink(box, '<Box href="/x" />')).toEqual([]);
  });

  test("the children, given or not", () => {
    const box = "render() { return this.props.children ? <a /> : <p />; }";
    expect(inALink(box, "<Box>words</Box>")).toEqual(LINK);
    expect(inALink(box, "<Box />")).toEqual([]);
  });

  test("through a component that hands the prop on", () => {
    const box = "render() { return <Inner href={this.props.to} />; }";
    expect(inALink(box, '<Box to="/x" />')).toEqual(LINK);
    expect(inALink(box, "<Box />")).toEqual([]);
  });
});

describe("where children stand under a condition", () => {
  const app = (members: string, tag: string) =>
    project({
      "app.tsx": `${HEAD} class Box extends Component<Props> { ${members} }
        class App extends Component<Props> { render() { return <div>${tag}</div>; } }
        bootstrap(<App />, null);`,
    }).findings;

  test("a link in one that is a link when it has an address", () => {
    const box =
      "render() { return this.props.href ? <a>{this.props.children}</a> : <button>{this.props.children}</button>; }";
    const said = (tag: string) => app(box, tag)["interactive-inside-interactive"].map((one) => one.outerBy);
    expect(said('<Box href="/x"><a>in</a></Box>')).toEqual(["Box"]);
    expect(said("<Box><a>in</a></Box>")).toEqual([]);
    expect(said("<Box><p><button>in</button></p></Box>")).toEqual(["Box"]);
  });

  test("what is inside may stand under what the wrapper is given", () => {
    const run = (inside: string) =>
      project({
        "app.tsx": `${HEAD}
          class Wrap extends Component<Props> { render() {
            return this.props.on ? <a>{this.props.children}</a> : <div>{this.props.children}</div>; } }
          class App extends Component<Props> { @state on = false; render() { return <Wrap on={this.on}>${inside}</Wrap>; } }
          bootstrap(<App />, null);`,
      }).findings["interactive-inside-interactive"].length;
    expect(run("{this.on ? <p /> : <a />}")).toBe(0);
    expect(run("{this.on && <a />}")).toBe(1);
    expect(run("<a />")).toBe(1);
  });

  test("a wrapper and what is in it that ask for opposite things", () => {
    const run = (page: string) =>
      project({
        "app.tsx": `${HEAD}
          class Wrap extends Component<Props> { render() {
            return this.props.on ? <a>{this.props.children}</a> : <div>{this.props.children}</div>; } }
          class List extends Component<Props> { render() {
            return this.props.on ? <ul>{this.props.children}</ul> : <div>{this.props.children}</div>; } }
          class Row extends Component<Props> { render() { return this.props.on ? <p /> : <li />; } }
          class Show extends Component<Props> { render() { return this.props.on ? this.props.children : null; } }
          class Card extends Component<Props> { @state on = false; render() {
            return <Wrap on={this.on}>{this.on ? <p /> : this.props.children}</Wrap>; } }
          class App extends Component<Props> { @state url = ""; get isEmpty() { return !this.url; } render() { return ${page}; } }
          bootstrap(<App />, null);`,
      }).findings;
    const links = (page: string) => run(page)["interactive-inside-interactive"].length;
    expect(links("<Wrap on={!this.url}><Inner href={this.url} /></Wrap>")).toBe(0);
    expect(links("<Wrap on={this.url}><Inner href={this.url} /></Wrap>")).toBe(1);
    expect(links("<Wrap on={this.url.length > 3}><Inner href={this.url} /></Wrap>")).toBe(0);
    expect(links("<Card><a /></Card>")).toBe(0);
    expect(links("<Wrap on={this.isEmpty}><Inner href={this.url} /></Wrap>")).toBe(0);
    expect(links("<Wrap on={!this.url}><Only href={this.url} /></Wrap>")).toBe(0);
    expect(links("<Wrap on><Only href={this.url} /></Wrap>")).toBe(1);
    expect(links("<Wrap on={!this.url}><Show on={this.url}><a /></Show></Wrap>")).toBe(0);
    expect(links("<Wrap on><Show on={this.url}><a /></Show></Wrap>")).toBe(1);
    expect(links("<Wrap on={!this.url}><Boxed on={this.url}><a /></Boxed></Wrap>")).toBe(0);
    const rows = run("<List on={!this.url}><Row on={this.url} /></List>");
    expect(rows["parent-with-a-foreign-child"]).toEqual([]);
    expect(rows["tag-needs-its-parent"]).toEqual([]);
  });

  test("a list while it is open", () => {
    const box = "@state on = false; render() { return this.on ? <ul>{this.props.children}</ul> : null; }";
    expect(app(box, "<Box><p>x</p><li>y</li></Box>")["parent-with-a-foreign-child"]).toHaveLength(1);
  });

  test("a child that is wrong in two places is said once", () => {
    const box =
      "@state on = false; render() { return this.on ? <ul>{this.props.children}</ul> : <ol>{this.props.children}</ol>; }";
    expect(app(box, "<Box><p>x</p></Box>")["parent-with-a-foreign-child"]).toHaveLength(1);
  });

  test("a row in one that is a table when it is asked to be", () => {
    const box =
      "render() { return this.props.on ? <tbody>{this.props.children}</tbody> : <div>{this.props.children}</div>; }";
    const said = (tag: string) => app(box, tag)["tag-needs-its-parent"].map((one) => [one.tag, one.foundBy]);
    expect(said("<Box><tr /></Box>")).toEqual([["tr", "Box"]]);
    expect(said("<table><Box on><tr /></Box></table>")).toEqual([]);
  });
});

test("a tag it gives twice under two props is reported once", () => {
  const run = project({
    "app.tsx": `${HEAD}
      class Box extends Component<Props> { render() { return <>{this.props.x && <li />}{this.props.y && <li />}</>; } }
      class App extends Component { render() { return <div><Box x y /></div>; } }
      bootstrap(<App />, null);`,
  });
  expect(run.findings["tag-needs-its-parent"]).toHaveLength(1);
});

test("a page that gives its own fields to many components is read in few steps", () => {
  const fields = Array.from({ length: 40 }, (_, at) => at);
  const before = stepsSoFar();
  const run = project({
    "app.tsx": `${HEAD}
      class Many extends Component<Props> { render() { return <>${fields
        .slice(0, 8)
        .map((at) => `{this.props.p${at} && <a />}`)
        .join("")}</>; } }
      class App extends Component {
        ${fields.map((at) => `@state f${at} = 0; set${at}() { this.f${at} = this.f${(at + 1) % 40}; }`).join("\n")}
        render() { return <div>${fields
          .map(
            (at) =>
              `<a><Many ${fields
                .slice(0, 8)
                .map((one) => `p${one}={this.f${(at + one) % 40}}`)
                .join(" ")} /></a>`,
          )
          .join("")}</div>; } }
      bootstrap(<App />, null);`,
  });
  expect(run.findings["interactive-inside-interactive"]).toHaveLength(40);
  // 82, and 722 where each class is read again for each tag.
  expect(stepsSoFar() - before).toBeLessThan(200);
});

describe("components that show their children in more than one place", () => {
  /** The row is in the one table, however many times the layout shows it. */
  test("a row in a table is in it once", () => {
    const run = project({
      "app.tsx": `import { Component, renderPage } from "@ramonda/core";
        class Layout extends Component<{ children?: any }> {
          render() { return <div><nav>{this.props.children}</nav><main>{this.props.children}</main></div>; } }
        class App extends Component { render() { return <Layout><table><tr><td>x</td></tr></table></Layout>; } }
        export const answer = renderPage(<App />);`,
    });
    expect(run.findings["tag-needs-its-parent"].map((one) => one.found)).toEqual(["table"]);
  });

  const graphOf = (source: string) =>
    Object.fromEntries(
      project({
        "package.json": '{ "name": "@acme/kit", "types": "index.d.ts" }',
        "a.tsx": `import { Component, state } from "@ramonda/core"; type Props = { children?: any }; ${source}`,
      }).graph.nodes.map((node) => [node.name, node.markup]),
    );

  test("two that show each other say the same whichever comes first", () => {
    const a = `export class A extends Component<Props> { @state k = 0; render() {
      return this.k ? <div>{this.props.children}</div> : <B>{this.props.children}</B>; } }`;
    const b = `export class B extends Component<Props> { @state k = 0; render() {
      return this.k ? <p>{this.props.children}</p> : <section><A>{this.props.children}</A></section>; } }`;
    const [one, other] = [graphOf(`${a}\n${b}`), graphOf(`${b}\n${a}`)];
    expect(one).toEqual(other);
    expect(one.A?.shows).toEqual([{ tags: ["div"] }, { tags: ["p"] }]);
  });

  test("and one nested in itself many times is read in few steps", () => {
    const nested = `${"<W>".repeat(40)}<span />${"</W>".repeat(40)}`;
    const before = stepsSoFar();
    const { Page } = graphOf(`export class W extends Component<Props> { @state k = 0; render() {
        if (this.k === 1) return <a>{this.props.children}</a>; if (this.k === 2) return <p>{this.props.children}</p>;
        if (this.k === 3) return <ul>{this.props.children}</ul>; return <label>{this.props.children}</label>; } }
      export class Page extends Component<Props> { render() { return ${nested}; } }`);
    // 2442, and 9562 where equal places are not one.
    expect(stepsSoFar() - before).toBeLessThan(4_000);
    expect(Page?.sometimes).toContainEqual({ tag: "a", inside: true });
  });
});

describe("nothing is claimed of a field a prop has to do with, however it gets there", () => {
  test.each([
    [
      "a callback with a body",
      "@state on = false; set(f: any) { this.on = f(this.on); } go() { this.set(() => { return this.props.on; }); } render() { return this.on ? <a /> : <p />; }",
    ],
    [
      "a handler beside a prop, in what a hook is given",
      "@state open = false; key = this.use(Toggle, () => ({ enabled: this.props.may, on: this.show })); show() { this.open = true; } render() { return this.open ? <a /> : <p />; }",
    ],
    [
      "a handler beside a prop, in what a function is given",
      "@state open = false; show() { this.open = true; } go() { other({ v: this.props.may, f: this.show }); } render() { return this.open ? <a /> : <p />; }",
    ],
    [
      "a function of the method's own",
      "@state open: any = false; go() { const put = (v: any) => { this.open = v; }; put(this.props.may); } render() { return this.open ? <a /> : <p />; }",
    ],
    [
      "an object made with a handler",
      "@state open = false; show() { this.open = true; } go() { const made = new other(this.show); made.run(this.props.may); } render() { return this.open ? <a /> : <p />; }",
    ],
    [
      "a button it hides",
      "@state on = false; go() { this.on = true; } render() { return <div><button hidden={!this.props.may} onclick={this.go} />{this.on && <a />}</div>; }",
    ],
    [
      "a handler beside a prop, by the name a hook gives the component",
      "@state open = false; key = this.use(Toggle, (self: any) => ({ enabled: self.props.may, on: self.show })); show() { this.open = true; } render() { return this.open ? <a /> : <p />; }",
    ],
    [
      "a handler taken out of this",
      "@state open = false; show() { this.open = true; } render() { const { show } = this; return <div>{this.props.may && <button onclick={show} />}{this.open && <a />}</div>; }",
    ],
    [
      "a prop put into an object it holds",
      "@state m: any = {}; go() { Object.assign(this.m, this.props.init); } render() { return this.m.x ? <a /> : <p />; }",
    ],
    [
      "a prop put into a list by another name",
      "@state m: any[] = []; go() { const m = this.m; m.push(this.props.k); } render() { return this.m[0] ? <a /> : <p />; }",
    ],
    [
      "a write by another name that a prop asks for",
      "@state m: any = {}; go() { const m = this.m; if (this.props.k) m.on = true; } render() { return this.m.on ? <a /> : <p />; }",
    ],
    [
      "a part taken out when a prop says so",
      "@state m: any = { x: 1 }; go() { if (this.props.k) delete this.m.x; } render() { return this.m.x ? <p /> : <a />; }",
    ],
    [
      "an input that a prop makes read-only",
      "@state text = ''; type(e: any) { this.text = e.target.value; } render() { return <div><input readonly={!this.props.edit} oninput={this.type} />{this.text && <a />}</div>; }",
    ],
    [
      "a button that a style hides",
      "@state on = false; go() { this.on = true; } render() { return <div><button style={{ display: this.props.may ? '' : 'none' }} onclick={this.go} />{this.on && <a />}</div>; }",
    ],
    ["a child in one that shows it when a prop says so", "render() { return <Boxed on={this.props.x}><a /></Boxed>; }"],
    [
      "a child ruled out by what is around it",
      "@state url = ''; render() { return <Boxed on={!this.url}><Only href={this.url} /></Boxed>; }",
    ],
    [
      "a list it parts by kind",
      "render() { return <>{this.props.items!.filter((i) => i.kind === 'link').map((i) => <a key={i} />)}{this.props.items!.filter((i) => i.kind !== 'link').map((i) => <p key={i} />)}</>; }",
    ],
  ])("%s", (_name, members) => {
    expect(inALink(members, "<Box items={[{ kind: 'text' }]} />")).toEqual([]);
  });
});

describe("what is still found", () => {
  const FILTERED = "{this.props.items!.filter((i) => i.on)";
  const MENU = "render() { return <nav>{this.props.items!.map((one) => <a key={one} />)}</nav>; }";
  test.each([
    [
      "a prop shown by a function with a body",
      "@state on = false; go() { this.on = !this.on; } render() { const title = () => { return this.props.title; }; return <div>{title()}<button onclick={this.go} />{this.on && <a />}</div>; }",
      "<Box />",
    ],
    [
      "rows after a switch that only sets a name",
      "render() { let l = ''; switch (this.props.kind) { case 'a': l = 'A'; break; default: l = 'B'; } return <nav>{l}{this.props.items!.map((i) => <a key={i} />)}</nav>; }",
      "<Box items={[1]} />",
    ],
    [
      "rows after a loop that skips",
      "render() { let n = 0; for (const one of LINKS) { if (!one) continue; n++; } return <nav>{n}{this.props.items!.map((i) => <a key={i} />)}</nav>; }",
      "<Box items={[1]} />",
    ],
    [
      "a list with one to fall back on",
      "render() { return <nav>{(this.props.items ?? LINKS).map((i) => <a key={i} />)}</nav>; }",
      "<Box />",
    ],
    [
      "a list and a constant one",
      "render() { return <nav>{[...(this.props.items ?? []), ...LINKS].map((i) => <a key={i} />)}</nav>; }",
      "<Box />",
    ],
    [
      "a constant list put after one",
      "render() { return <nav>{(this.props.items ?? []).concat(LINKS).map((i) => <a key={i} />)}</nav>; }",
      "<Box />",
    ],
    ["a list of any type", MENU, "<Box items={other} />"],
    ["a list a function gives", MENU, "<Box items={other()} />"],
    [
      "a list filtered once to count and once to show",
      `render() { return <nav>${FILTERED}.length > 0 && <b />}${FILTERED}.map((i) => <a key={i} />)}</nav>; }`,
      "<Box items={[1]} />",
    ],
    [
      "two parts of a list with the same row",
      `row(i: any) { return <a key={i} />; } render() { return <nav>${FILTERED}.map(this.row)}{this.props.items!.filter((i) => !i.on).map(this.row)}</nav>; }`,
      "<Box items={[1]} />",
    ],
    [
      "a prop told beside data of its own",
      "@state on = false; go() { this.on = !this.on; this.props.onchange?.(this.props.name, this.on); } render() { return <div class={this.props.class} aria-label={this.props.name}><button onclick={this.go} />{this.on && <a />}</div>; }",
      "<Box />",
    ],
    [
      "a child in one that data of its own opens",
      "@state open = false; go() { this.open = true; } render() { return <div><button onclick={this.go} /><Boxed on={this.open}><a /></Boxed></div>; }",
      "<Box />",
    ],
    [
      "two locals of one name",
      "@state a: any; @state b: any; x() { const k = this.a.k; return k > 1 ? this.y() : null; } y() { const k = this.b.k; return k > 1 ? <p /> : <a />; } render() { return this.x(); }",
      "<Box />",
    ],
    [
      "a default that runs into a case",
      "render() { switch (this.props.kind) { default: case 'link': return <a />; case 'p': return <p />; } }",
      "<Box />",
    ],
    [
      "a case that runs into the default",
      "render() { switch (this.props.kind) { case 'p': return <p />; case 'link': default: return <a />; } }",
      "<Box />",
    ],
  ])("%s", (_name, members, tag) => {
    expect(inALink(members, tag)).toEqual(LINK);
  });

  test("but not of a list left out, or one with nothing in it", () => {
    expect(inALink(MENU, "<Box />")).toEqual([]);
    expect(inALink(MENU, "<Box items={[]} />")).toEqual([]);
    expect(inALink(MENU, "<Box items={this.props.on ? [] : LINKS} />")).toEqual([]);
  });

  test("nor of a case the prop is not", () => {
    const members =
      "render() { switch (this.props.kind) { default: case 'link': return <a />; case 'p': return <p />; } }";
    expect(inALink(members, '<Box kind="p" />')).toEqual([]);
  });
});

test("a tag that stands where its condition cannot hold", () => {
  const run = (body: string) =>
    project(
      {
        "app.tsx": `${HEAD}
          class Wrap extends Component<Props> { render() { return this.props.on ? <a>{this.props.children}</a> : <div>{this.props.children}</div>; } }
          class App extends Component<Props> { @state on = false; @state user: any; render() { ${body} } }
          bootstrap(<App />, null);`,
      },
      { strict: true },
    ).findings["interactive-inside-interactive"].length;
  const shown = "<Wrap on={this.on}><a /></Wrap>";
  expect(run(`return ${shown};`)).toBe(1);
  expect(run(`switch (this.on) { case true: return <p />; default: return ${shown}; }`)).toBe(0);
  expect(run(`switch (this.on) { case true: return <p />; } return ${shown};`)).toBe(0);
  expect(run(`if (!this.on) { load(); } else { return <p />; } return ${shown};`)).toBe(0);
  expect(run(`if (!this.on) return <p />; return ${shown};`)).toBe(1);
  expect(run("let to = ''; if (!this.on) to = '/x'; return <Wrap on={this.on}><Inner href={to} /></Wrap>;")).toBe(0);
});

test("what is not known to show together is not reported, however it is written", () => {
  const run = (page: string, before = "") =>
    project(
      {
        "app.tsx": `${HEAD}
          class Wrap extends Component<Props> { render() { return this.props.on ? <a>{this.props.children}</a> : <div>{this.props.children}</div>; } }
          class Mode extends Component<Props> { render() { return this.props.kind!.includes("link") ? <a>{this.props.children}</a> : null; } }
          class App extends Component<Props> { @state on = false; @state url = ""; @state rows: any[] = [];
            get isEmpty() { return this.rows.length === 0; } render() { ${before} return ${page}; } }
          bootstrap(<App />, null);`,
      },
      { strict: true },
    ).findings["interactive-inside-interactive"].length;
  const isEmpty = "const isEmpty = this.rows.length === 0;";
  expect(run("<Wrap on={this.rows.length > 0}>{isEmpty && <a />}</Wrap>", isEmpty)).toBe(0);
  expect(run("<Wrap on={this.rows.length > 0}>{this.isEmpty && <a />}</Wrap>")).toBe(0);
  expect(run("<Mode kind={this.url ? 'plain' : 'link'}><Inner href={this.url} /></Mode>")).toBe(0);
  expect(run("<Mode kind='link'><a /></Mode>")).toBe(1);
  // The one around is always there, and what stands between is not what decides.
  expect(run("<a><Boxed on={this.on}><Only href={this.url} /></Boxed></a>")).toBe(1);
  expect(run("<a><Boxed on={!this.url}><Only href={this.url} /></Boxed></a>")).toBe(0);
});

test("a row is not claimed of a constant list that is filtered", () => {
  const run = (list: string) =>
    project(
      {
        "app.tsx": `${HEAD}
          class Box extends Component<Props> { render() { return <>{${list}.map((k: any) => <li key={k} />)}<p /></>; } }
          class App extends Component { render() { return <div><Box /></div>; } }
          bootstrap(<App />, null);`,
      },
      { strict: true },
    ).findings["tag-needs-its-parent"].length;
  expect(run("LINKS")).toBe(1);
  expect(run("LINKS.filter((l) => l === this.props.role)")).toBe(0);
  expect(run("[this.props.x && 'x'].filter(Boolean)")).toBe(0);
});

describe("nothing is claimed of a tag that what is asked further up rules out", () => {
  test.each([
    [
      "a `default` under a case",
      "@state k = 'a'; render() { switch (this.k) { case 'a': return <p>{this.body()}</p>; default: return <p />; } } body() { switch (this.k) { case 'a': return <b />; default: return <a />; } }",
    ],
    [
      "two cases under another",
      "@state k = 'a'; render() { return this.k === 'a' ? <p>{this.body()}</p> : <p />; } body() { switch (this.k) { case 'b': case 'c': return <a />; case 'a': return <b />; } return null; }",
    ],
    [
      "a check that throws",
      "@state u: any; check() { if (!this.props.k) throw new Error(); } @created go() { this.check(); this.u = 1; } render() { return this.u ? <a /> : <p />; }",
    ],
    [
      "a prop that makes a call throw",
      "@state u: any; @created go() { try { new URL(this.props.k); } catch { this.u = true; } } render() { return this.u ? <a /> : <p />; }",
    ],
    [
      "a list that a prop turns on",
      "@state rows: any[] = []; render() { return <p>{list(this.props.group && this.rows, (r) => <a />)}</p>; }",
    ],
    [
      "not `null` under `null`",
      "@state u: any; render() { if (this.u === null) return <p>{this.b()}</p>; return <p />; } b() { return this.u !== null ? <a /> : <b />; }",
    ],
    [
      "something under `null`",
      "@state u: any; render() { if (this.u === null) return <p>{this.b()}</p>; return <p />; } b() { return this.u ? <a /> : <b />; }",
    ],
  ])("%s", (_name, members) => {
    expect(inALink(members, "<Box group={null} />")).toEqual([]);
  });

  test("a method that is called when there is nothing", () => {
    const run = (called: string) =>
      project(
        {
          "app.tsx": `${HEAD}
            class App extends Component<Props> { @state url = ""; @state on = false;
              card() { return <a href="/"><Inner href={this.url} /></a>; } render() { return ${called}; } }
            bootstrap(<App />, null);`,
        },
        { strict: true },
      ).findings["interactive-inside-interactive"].length;
    expect(run("this.url ? <p /> : this.card()")).toBe(0);
    expect(run("this.on ? <p /> : this.card()")).toBe(1);
    expect(run("this.card()")).toBe(1);
  });
});

test("what is asked of data of its own is still found", () => {
  const group =
    "@state k = 'a'; render() { switch (this.k) { case 'a': return <p />; case 'b': case 'c': return <a />; default: return <p />; } }";
  expect(inALink(group)).toEqual(LINK);
  const asks =
    "@state user: any; @created async go() { try { this.user = await other(this.props.id); } catch { this.user = null; } } render() { return this.user === null ? <a /> : <p />; }";
  expect(inALink(asks)).toEqual(LINK);
  const menu = "render() { return <ul>{this.props.items!.map((r) => <li key={r}><a /></li>)}</ul>; }";
  expect(inALink(menu, "<Box items={this.props.items ?? []} />")).toEqual(LINK);
  expect(inALink(menu, "<Box items={other || []} />")).toEqual(LINK);
});

import { describe, expect, test } from "vitest";
import { project } from "./projectInAFolder";

/**
 * Markup that shows under a condition. One the app cannot settle, a user that comes from the server, may show at any
 * moment, so what is wrong then is wrong. One that rests on a prop is settled by what the tag writes.
 */
const HEAD = `import { Component, Hook, bootstrap, list, state, createContext, compute } from "@ramonda/core";
  type Props = { children?: any; href?: string; kind?: string; on?: boolean; items?: any[]; [key: string]: any };
  declare const load: () => Promise<any>; declare const other: any;`;

/** The findings about a component `Box` with these members, where it is written in `<a>`. */
function inALink(members: string, tag = "<Box />", more = ""): string[] {
  const run = project({
    "app.tsx": `${HEAD} ${more}
      class Box extends Component<Props> { ${members} }
      class App extends Component<Props> { @state url = ""; @state on = false; render() { return <a href="/">${tag}</a>; } }
      bootstrap(<App />, null);`,
  });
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
    const more = "class Inner extends Component<Props> { render() { return this.props.href ? <a /> : <p />; } }";
    const box = "render() { return <Inner href={this.props.to} />; }";
    expect(inALink(box, '<Box to="/x" />', more)).toEqual(LINK);
    expect(inALink(box, "<Box />", more)).toEqual([]);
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

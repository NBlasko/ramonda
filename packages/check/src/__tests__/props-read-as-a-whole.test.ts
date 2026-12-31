import { expect, test } from "vitest";
import { project } from "./projectInAFolder";

const found = (source: string) =>
  project({
    "app.tsx": `import { Component, Hook, bootstrap, forwarded } from "@ramonda/core";
      type Props = { children?: any; tone?: string; attrs?: any; [key: string]: any };
      declare const Sheet: any; declare const omit: any; ${source}`,
  }).findings["props-read-as-a-whole"].map((one) => [one.kind, one.of, one.instead]);

const box = (body: string, members = "") =>
  found(`class Box extends Component<Props> { ${members} render() { ${body} } }`);

test.each([
  ["a spread", "return <div {...this.props} />;", ["spread", "this.props", "{...forwarded(this, [])}"]],
  [
    "a spread beside children",
    "return <div {...this.props}>{this.props.children}</div>;",
    ["spread", "this.props", '{...forwarded(this, ["children"])}'],
  ],
  ["a cast", "return <div {...(this.props as any)} />;", ["spread", "this.props", "{...forwarded(this, [])}"]],
  ["to a component", "return <Box {...this.props} />;", ["spread", "this.props", "{...forwarded(this, [])}"]],
  [
    "what is left of them",
    'const { tone, "aria-label": label, children: kids, ...rest } = this.props; return <div {...rest}>{kids}</div>;',
    ["rest", "this.props", 'const rest = forwarded(this, ["tone", "aria-label", "children"])'],
  ],
  [
    "an object",
    "const all = { ...this.props, id: 'x' }; return <div {...all} />;",
    ["spread", "this.props", "...forwarded(this, [])"],
  ],
  [
    "a constant",
    "const props = this.props; return <div {...props} />;",
    ["spread", "props", "{...forwarded(this, [])}"],
  ],
  [
    "taken out of this",
    "const { props } = this; return <div {...props} />;",
    ["spread", "props", "{...forwarded(this, [])}"],
  ],
  [
    "Object.assign",
    "const all = Object.assign({}, this.props); return <div {...all} />;",
    ["assign", "this.props", "forwarded(this, [])"],
  ],
  [
    "Object.entries",
    "return <p>{Object.entries(this.props).length}</p>;",
    ["own", "this.props", "Object.entries(forwarded(this, []))"],
  ],
  [
    "JSON.stringify",
    "return <p>{JSON.stringify(this.props, null, 2)}</p>;",
    ["stringify", "this.props", "JSON.stringify(forwarded(this, []))"],
  ],
  [
    "for…in",
    "for (const key in this.props) console.log(key); return <p />;",
    ["for-in", "this.props", "for (… in forwarded(this, []))"],
  ],
  ["in", 'return "tone" in this.props ? <p /> : <b />;', ["in", "this.props", "this.props.tone !== undefined"]],
])("%s is reported, with what to write", (_, body, issue) => {
  expect(box(body)).toEqual([issue]);
});

test.each([
  ["forwarded", 'return <div {...forwarded(this, ["children"])}>{this.props.children}</div>;'],
  ["a group given in one prop", "return <div {...this.props.attrs} />;"],
  ["names taken apart", "const { tone, children } = this.props; return <p title={tone}>{children}</p>;"],
  ["the rest of one of them", "const { id, ...rest } = this.props.attrs; return <p id={id} {...rest} />;"],
  ["a function that may read them by name", 'return <p>{omit(this.props, ["tone"])}</p>;'],
  ["a class written inside", "const Other = class { props = {}; all() { return { ...this.props }; } }; return <p />;"],
  [
    "an Object of the app's own",
    "const Object = { keys: (one: any) => one.tone }; return <p>{Object.keys(this.props)}</p>;",
  ],
])("%s is left alone", (_, body) => {
  expect(box(body)).toEqual([]);
});

test("in a hook it says to read each by its name, as `forwarded` takes a component", () => {
  expect(found("class Trap extends Hook<Props> { all() { return { ...this.props }; } }")).toEqual([
    ["spread", "this.props", undefined],
  ]);
});

/** There `self` is the hook. */
test("and so does a props callback written in a hook", () => {
  expect(
    found("class Trap extends Hook<Props> { one = this.use(Sheet, (self: any) => ({ ...self.props })); }"),
  ).toEqual([["spread", "self.props", undefined]]);
});

test("the component given to a hook's props callback is asked the same way", () => {
  expect(box("return <p />;", "sheet = this.use(Sheet, (self: any) => ({ ...self.props, on: true }));")).toEqual([
    ["spread", "self.props", "...forwarded(self, [])"],
  ]);
});

test("a base class of the app's own is read once, where it is written", () => {
  expect(
    found(`class Base extends Component<Props> { render(): any { return <p {...this.props} />; } }
      class One extends Base {} class Two extends Base {}`),
  ).toHaveLength(1);
});

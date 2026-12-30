import { Component, compute, created, mounted, onWindow, state } from "@ramonda/core";

/** Every way a value goes on from where it is read: which part of an object, which argument, which write. */

class InAnObject extends Component {
  layout = { width: window.innerWidth, columns: 3 }; // quiet: the page has the columns
  deep = { size: { width: window.innerWidth, columns: 3 } }; // quiet
  quoted = { "page-x": window.pageXOffset }; // REPORT shown
  measure() {
    return { width: window.innerWidth, columns: 3 }; // quiet
  }
  render() {
    const { layout } = this;
    const pair = [window.scrollX, 2]; // quiet: the second is shown
    const [, two] = pair;
    const shown = [window.scrollY, 2]; // REPORT the first is
    const { columns, ...others } = { columns: 3, height: window.innerHeight }; // REPORT the rest has it
    return (
      <div>
        {layout.columns + this.deep.size.columns + this.measure().columns + two + columns}
        <Columns layout={{ width: window.innerHeight, columns: 3 }} />
        {shown[0]}
        {others.height}
        {this.quoted["page-x"]}
      </div>
    );
  }
}

class Columns extends Component {
  render() {
    return <p>{this.props.layout.columns}</p>;
  }
}

class Missing extends Component {
  storage = window.localStorage; // REPORT asked for an item in the next field
  seen = this.storage.getItem("seen");
  langs = [...navigator.languages]; // REPORT it throws
  render() {
    const session = window.sessionStorage; // REPORT asked in the next line
    const item = session.getItem("a");
    const { matchMedia } = window; // REPORT called
    matchMedia("print");
    const kept = window.indexedDB; // quiet: asked first
    kept?.open("a");
    try {
      localStorage.getItem("x"); // REPORT it is thrown again
    } catch (error) {
      throw error;
    }
    return <button onclick={() => item}>x</button>;
  }
}

class Rewritten extends Component {
  @state isClient = false;
  @state chart?: string;
  #own = window.outerWidth; // REPORT the browser does not run `fill` again
  size = { width: window.outerHeight }; // REPORT nor this
  @created() fill() {
    this.#own = 800;
    this.size.width = 800;
  }
  render() {
    let width = window.scrollY; // quiet: 800 in the first render
    if (!this.isClient) width = 800;
    let label = "";
    if (window.scrollX > 9 /* REPORT each half writes the label */) label = "far";
    else label = "near";
    const wide = window.innerWidth > 9; // quiet: `chart` starts with nothing
    return (
      <p>
        {width}
        {label}
        {wide && this.chart ? "a" : "b"}
        {this.#own + this.size.width}
      </p>
    );
  }
}

class Untouched extends Component {
  @state ratio = window.devicePixelRatio; // REPORT `track` writes nothing
  @state mobile = navigator.userAgent.includes("Mobi"); // REPORT a server answers for no browser
  @state touch = navigator.platform.includes("iP"); // REPORT it throws
  @state name = (window.localStorage?.getItem("name") ?? "a").trim(); // REPORT shown
  @state langs = typeof window !== "undefined" && [navigator.language]; // quiet: an array is in the page
  @created() load() {
    this.track();
  }
  track() {}
  get narrow() {
    return window.innerWidth < 5; // REPORT taken out of `this`
  }
  render() {
    const { narrow } = this;
    return (
      <p>
        {this.ratio}
        {this.mobile ? 1 : 2}
        {this.touch}
        {this.name}
        {String(this.langs)}
        {narrow}
      </p>
    );
  }
}

class Given extends Component {
  last = 0;
  note(size: number) {
    this.last = size;
    return "x";
  }
  double(size: number) {
    return size * 2;
  }
  render() {
    return (
      <p>
        {this.note(window.innerHeight)}
        {this.double(window.innerWidth) /* REPORT its answer is made of it */}
      </p>
    );
  }
}

/** Each used twice in the next: asked again every time, it took twice as long at every step. */
class Doubling extends Component {
  render() {
    const v0 = window.innerWidth;
    const v1 = v0 + v0 / 2;
    const v2 = v1 + v1 / 2;
    const v3 = v2 + v2 / 2;
    const v4 = v3 + v3 / 2;
    const v5 = v4 + v4 / 2;
    const v6 = v5 + v5 / 2;
    const v7 = v6 + v6 / 2;
    const v8 = v7 + v7 / 2;
    const v9 = v8 + v8 / 2;
    const v10 = v9 + v9 / 2;
    const v11 = v10 + v10 / 2;
    const v12 = v11 + v11 / 2;
    const v13 = v12 + v12 / 2;
    const v14 = v13 + v13 / 2;
    const v15 = v14 + v14 / 2;
    const v16 = v15 + v15 / 2;
    const v17 = v16 + v16 / 2;
    const v18 = v17 + v17 / 2;
    const v19 = v18 + v18 / 2;
    const v20 = v19 + v19 / 2;
    const v21 = v20 + v20 / 2;
    const v22 = v21 + v21 / 2;
    const v23 = v22 + v22 / 2;
    const v24 = v23 + v23 / 2;
    const v25 = v24 + v24 / 2;
    const v26 = v25 + v25 / 2;
    const v27 = v26 + v26 / 2;
    const v28 = v27 + v27 / 2;
    const v29 = v28 + v28 / 2;
    const v30 = v29 + v29 / 2;
    const v31 = v30 + v30 / 2;
    const v32 = v31 + v31 / 2;
    const v33 = v32 + v32 / 2;
    const v34 = v33 + v33 / 2;
    const v35 = v34 + v34 / 2;
    const v36 = v35 + v35 / 2;
    const v37 = v36 + v36 / 2;
    const v38 = v37 + v37 / 2;
    const v39 = v38 + v38 / 2;
    const v40 = v39 + v39 / 2;
    return <button onclick={() => v40}>x</button>;
  }
}

class Annotated extends Component {
  @state screen: { width: number } = window.screen; // REPORT its width is read below
  @state langs?: readonly string[] = navigator.languages; // REPORT `undefined` is not in the page
  @state width = window.innerWidth; // REPORT only the browser writes it
  @state isClient = false;
  @mounted() watch(env: string) {
    if (env === "server") return;
    this.width = window.innerWidth;
    window.addEventListener("resize", () => {
      this.width = window.innerWidth;
    });
  }
  render() {
    let height;
    if (typeof window !== "undefined") {
      height = window.innerHeight; // REPORT the guard holds on the server
    } else {
      height = 1024;
    }
    let store = window.localStorage; // quiet: another takes its place
    if (!store) store = memory;
    store.getItem("seen");
    const { matchMedia = noMedia } = window; // quiet: the default is called
    matchMedia("print");
    const viewport = window.visualViewport!; // REPORT read in the next line
    const scale = viewport.scale;
    const compact = window.innerWidth < 600 || !this.isClient; // quiet: `true` on both sides
    const layout = (() => ({ width: window.innerWidth, columns: 3 }))(); // quiet
    const typed = { width: window.innerWidth, columns: 3 } satisfies object; // quiet
    let round: unknown = [];
    round = [round, window.scrollX]; // REPORT shown, and inside itself
    return (
      <p onclick={() => scale}>
        {this.screen.width}
        {this.langs?.length ?? 0}
        {this.width}
        {height}
        {compact ? "small" : "wide"}
        {layout.columns + typed.columns}
        {round}
        <Section item={{ children: "menu" }}>
          <Late />
        </Section>
      </p>
    );
  }
}
declare const memory: Storage;
declare const noMedia: (query: string) => unknown;

/** Shows the children of something it was given, and its own only later. */
class Section extends Component {
  @state ready = false;
  render() {
    return (
      <div>
        {this.props.item.children}
        {this.ready ? this.props.children : null}
      </div>
    );
  }
}

class Late extends Component {
  render() {
    return <p>{window.innerWidth}</p>; // quiet: Section keeps it
  }
}

class Measuring extends Component {
  @state isClient = false;
  measure() {
    return window.scrollX; // quiet: the class that is built shows it on a branch
  }
  render() {
    return <p>{this.measure()}</p>;
  }
}

class Guarding extends Measuring {
  measure() {
    const raw = super.measure();
    return this.isClient ? raw : 0;
  }
}

function twice(size: number) {
  return size * 2;
}

class ByTheCall extends Component {
  @state isClient = false;
  @state user?: string;
  last = 0;
  @created({ env: "server" }) load() {
    this.user = "Ana";
  }
  render() {
    const mine = twice(window.innerWidth); // quiet: only the other call is shown
    const shown = twice(window.innerHeight); // REPORT this call is
    const before = this.last;
    this.last = window.innerWidth; // quiet: the page has what was there before
    const { isClient } = this;
    const wide = window.innerWidth > 900; // quiet: `isClient` starts at `false`
    const greets = window.innerHeight > 900; // quiet: `user` is another question
    let theme: string;
    try {
      theme = localStorage.getItem("theme") ?? "light"; // REPORT the `catch` is the server's answer
    } catch {
      theme = "light";
    }
    return (
      <p className={theme} onclick={() => mine}>
        {twice(3) + shown + before}
        {wide && isClient ? "a" : "b"}
        {greets && this.user ? "c" : "d"}
        <Local width={window.innerWidth /* REPORT shown, through a local of its props */} />
      </p>
    );
  }
}

class Local extends Component {
  render() {
    const props = this.props;
    const { width } = props;
    return <b>{width}</b>;
  }
}

/** A lifecycle with no `env` runs on the server, and is awaited there. */
class Starting extends Component {
  @state theme = "light";
  @state saved = "";
  @created() load() {
    this.theme = localStorage.getItem("theme") ?? "light"; // REPORT it throws
  }
  @mounted() async measure() {
    window.matchMedia("print"); // REPORT it throws
  }
  @mounted({ env: "client" }) look() {
    this.saved = localStorage.getItem("saved") ?? ""; // quiet: the browser's own
  }
  @created() ask(env: string) {
    if (env === "client") this.saved = localStorage.getItem("saved") ?? ""; // quiet: the same
  }
  @created() careful() {
    try {
      this.read();
    } catch {}
  }
  read() {
    return sessionStorage.getItem("a"); // quiet: caught where it is called
  }
  render() {
    for (const language of navigator.languages) console.log(language); // REPORT it throws
    const {
      screen: { width }, // REPORT it throws
    } = window;
    const query = window.matchMedia?.("print"); // REPORT read in the next line
    const matches = query.matches;
    return <button onclick={() => width + matches}>{this.theme + this.saved}</button>;
  }
}

/** What the base writes and this class writes over: `this[name]` is the nearest. */
class Loading extends Component {
  saved = "";
  @created() load() {
    this.saved = localStorage.getItem("a") ?? ""; // quiet: Loaded has its own
  }
  other() {}
  @mounted() later() {}
  render() {
    return <p>{this.saved}</p>;
  }
}

class Loaded extends Loading {
  load() {
    this.saved = "x";
  }
  later() {
    localStorage.getItem("b"); // REPORT it throws
  }
}

class Settled extends Component {
  @state isClient = false;
  @state width = window.innerWidth; // REPORT the store calls back later
  @state theme = typeof localStorage !== "undefined" ? (localStorage.getItem("theme") ?? "light") : "light"; // REPORT
  sizes = { width: window.innerWidth, columns: 2 }; // quiet: the page has the columns
  @compute get ready() {
    return this.isClient;
  }
  @mounted() watch(env: string) {
    this.isClient = env === "client";
    store.subscribe(() => {
      this.width = 3;
    });
  }
  @created() start() {
    this.fetched().catch(() => {});
    try {
      this.unawaited();
    } catch {}
  }
  async fetched() {
    localStorage.getItem("a"); // quiet: its promise is caught
  }
  async unawaited() {
    localStorage.getItem("b"); // REPORT the `try` is over by then
  }
  render() {
    const wide = window.innerWidth > 900; // quiet: `ready` starts at `false`
    let height = window.innerHeight; // REPORT the server alone has 800
    if (height === undefined) height = 800;
    const canPrint = "matchMedia" in window; // REPORT shown
    const later = () => {
      height = 1;
    };
    return (
      <p className={this.theme} onclick={later}>
        {this.width}
        {(this.sizes ?? fallback).columns}
        {wide && this.ready ? "a" : "b"}
        {wide && this.isClient ? "a" : "b"}
        {height}
        {canPrint ? "print" : null}
      </p>
    );
  }
}
declare const store: { subscribe(run: () => void): () => void };
declare const fallback: { width: number; columns: number };

class Asked extends Component {
  @state loading = true;
  @state open = false;
  @state items: string[] = [];
  @state dark =
    typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches; // REPORT
  @state size = 0;
  width = 0;
  @created() load() {
    this.width = window.innerWidth; // REPORT a plain field is not in the page
    this.size = window.innerHeight; // quiet: `@state` is
  }
  @mounted() @onWindow("resize") measure() {
    this.size = window.matchMedia("print").matches ? 1 : 2; // REPORT the first of the two runs it
  }
  render() {
    const wide = window.innerWidth > 900; // quiet: each is asked with another question
    const tall = window.innerHeight > 900; // REPORT it chooses the text
    const both = window.outerWidth > 900 && window.outerHeight > 900; // REPORT
    const itself = itself && this.props.x;
    let label = "a";
    if (window.scrollX > 9) {
      if (this.open) label = "b"; // quiet: closed on both sides
    }
    return (
      <p {...{ onscroll: window.scrollY, title: "x" }}>
        {wide && !this.loading ? "a" : "b"}
        {wide && this.items.length > 0 ? "a" : "b"}
        {wide && itself ? "a" : "b"}
        {tall && "tall"}
        {both ? "a" : "b"}
        {label}
        {this.dark ? 1 : 2}
        {this.width + this.size}
      </p>
    );
  }
}

export class Ways extends Component {
  render() {
    return (
      <div>
        <InAnObject />
        <Missing />
        <Rewritten />
        <Untouched />
        <Given />
        <Doubling />
        <Annotated />
        <ByTheCall />
        <Starting />
        <Loaded />
        <Settled />
        <Asked />
        <Guarding />
      </div>
    );
  }
}

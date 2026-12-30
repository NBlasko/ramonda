import { Component, compute, createRoutes, list, mounted, renderPage, state } from "@ramonda/core";
import { readLocale, savedLocale } from "./helpers";
import { Based } from "./base";
import { ByName, Guarded, Listening, Sized } from "./hooks";

/** Every read here runs on the server. */
class Page extends Component {
  @state width = window.innerWidth; // REPORT a field
  @state locale = readLocale(); // REPORT in helpers.ts, through a helper
  @state saved = savedLocale(); // quiet: it catches
  @state guess = window.innerWidth ?? 800; // quiet: answered for
  @state theme = window.localStorage?.getItem("theme") ?? "light"; // quiet: `?.`
  @state known = typeof localStorage === "undefined" ? "" : localStorage.getItem("a"); // quiet: a branch
  @state built = import.meta.env.SSR ? "en" : navigator.language; // quiet: a branch
  @state held = typeof window !== "undefined" ? localStorage.getItem("b") : ""; // REPORT the server has a window
  @state later = 0;
  @state isClient = false;
  @state many = matchMedia ? 1 : 0; // REPORT bare, so it throws

  sized = this.use(Sized);
  guarded = this.use(Guarded);
  byName = this.use(ByName, this.options);
  listening = this.use(Listening, () => ({ width: window.outerWidth, on: () => window.scrollY })); // REPORT outerWidth

  options() {
    return { at: window.scrollX }; // REPORT a callback handed by name
  }

  save = debounce(() => localStorage.setItem("a", "b")); // quiet: runs later

  @mounted({ env: "client" }) measure() {
    this.later = window.innerWidth; // quiet: the fix
  }

  @compute get wide() {
    return window.innerWidth > 900; // REPORT read by the render
  }

  row(name: string) {
    return <li>{name + screen.width}</li>; // REPORT through list
  }

  chart() {
    return <Chart />;
  }

  render() {
    const { innerHeight, name } = window; // REPORT a destructure
    return (
      <main onclick={() => localStorage.clear()}>
        {window.innerWidth > 700 ? <Wide /> : null /* REPORT the condition */}
        {this.isClient ? window.innerWidth : 0 /* quiet: the documented pattern */}
        {this.isClient && this.chart() /* quiet */}
        {typeof window !== "undefined" && window["devicePixelRatio"] /* REPORT */}
        {this.wide ? 1 : 2}
        {list(["a"], this.row)}
        {["a"].map((one) => one + self.innerHeight) /* REPORT */}
        <ClientOnly>
          <Chart />
        </ClientOnly>
        <Frame>
          <Inner />
        </Frame>
        <Slotted header={<Chart />} />
        <Based />
        <Early />
        {innerHeight + name}
      </main>
    );
  }
}

declare function debounce<T>(fn: T): T;

/** Shown only behind a branch, in both places. */
class Chart extends Component {
  width = window.innerWidth; // quiet
  render() {
    return <p>{navigator.language}</p>; // quiet
  }
}

class Wide extends Component {
  render() {
    return <p>{window.innerWidth}</p>; // quiet: behind a branch
  }
}

class ClientOnly extends Component {
  @state ready = false;
  render() {
    return this.ready ? this.props.children : null;
  }
}

class Frame extends Component {
  render() {
    return <div>{this.props.children}</div>;
  }
}

class Slotted extends Component {
  render() {
    return <div />;
  }
}

class Inner extends Component {
  render() {
    return <p>{navigator.language}</p>; // REPORT built by Page, through Frame
  }
}

class Early extends Component {
  @state ready = false;
  render() {
    if (typeof window === "undefined") return null;
    const first = document.cookie; // REPORT the line above never leaves
    if (!this.ready) return <p>{first}</p>;
    return <p>{window.innerWidth}</p>; // quiet: after a return on a branch
  }
}

/** Nothing builds it. */
class Unused extends Component {
  render() {
    return <p>{window.innerWidth}</p>;
  }
}

/** A local of the same name is not the browser's. */
class Named extends Component {
  render() {
    const window = { innerWidth: 3 };
    const screen = 4;
    const conf = { matchMedia: 1, screen };
    return (
      <p>
        {window.innerWidth}
        {screen}
        {conf.matchMedia}
      </p>
    );
  }
}

export const routes = createRoutes({ "/": <Page />, "/named": <Named /> });

export async function serve(ready: boolean) {
  if (!ready) return undefined;
  return renderPage(<Page />);
}

export { Unused };

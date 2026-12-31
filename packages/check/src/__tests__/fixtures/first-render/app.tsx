import { Component, bootstrap, compute, created, list, mounted, renderPage, state } from "@ramonda/core";
import { createRoutes, RouteOutlet } from "@ramonda/router";
import { Ways } from "./ways";
import { Installed } from "./installed";
import { readLocale, savedLocale, savedPrefs } from "./helpers";
import { Again, Based, Handed, Own } from "./base";
import { ByName, Guarded, Listening, Sized, Tip } from "./hooks";

/** Every read here runs on the server. */
class Page extends Component {
  @state width = window.innerWidth; // REPORT the render shows it
  @state locale = readLocale(); // reported in helpers.ts, through a helper
  @state saved = savedLocale(); // quiet: it catches
  @state guess = window.innerWidth ?? 800; // REPORT the render shows it, and each side its own
  @state shownSaved = savedLocale(); // reported in helpers.ts: the same, through a `catch`
  start = window.innerHeight; // quiet: only a handler reads it, and the browser has run this again
  below = -window.scrollY; // quiet: the same
  language = navigator.language || "en"; // REPORT the render shows it
  bare = innerWidth; // REPORT it throws
  store = localStorage; // REPORT it throws before Node 25
  handlers = {
    resize() {
      return window.matchMedia("print"); // quiet: runs later
    },
  };

  @state theme = window.localStorage?.getItem("theme") ?? "light"; // quiet: does not throw, not shown
  @state known = typeof localStorage === "undefined" ? "" : localStorage.getItem("a"); // quiet: a branch
  @state built = import.meta.env.SSR ? "en" : navigator.language; // quiet: a branch
  @state held = typeof window !== "undefined" ? localStorage.getItem("b") : ""; // REPORT the server has a window
  @state later = 0;
  @state isClient = false;
  @state many = matchMedia ? 1 : 0; // REPORT bare, so it throws

  sized = this.use(Sized);
  guarded = this.use(Guarded);
  byName = this.use(ByName, this.options);
  listening = this.use(Listening, () => ({ width: window.screen.width, on: () => window.scrollY })); // REPORT screen, it throws

  options() {
    return { at: window.visualViewport.scale }; // REPORT a callback handed by name
  }

  save = debounce(() => localStorage.setItem("a", "b")); // quiet: runs later

  @mounted({ env: "client" }) measure() {
    this.later = window.innerWidth; // quiet: the fix
  }

  @compute get wide() {
    return window.innerWidth > 900; // REPORT read by the render
  }

  row(name: string) {
    return <li>{name + screen.width}</li>; // quiet: a list may be empty
  }

  chart() {
    return <Chart />;
  }

  grab() {
    return this.start + this.below;
  }

  render() {
    const saved = {
      get theme() {
        return localStorage.getItem("theme");
      },
    };
    function later() {
      return window.outerWidth; // quiet: only defined
    }
    const seen: unknown[] = [];
    for (const one of ["a"]) seen.push(one, window.pageYOffset); // quiet: a loop
    const { innerHeight, name } = window; // REPORT a destructure
    return (
      <main onclick={() => localStorage.clear()}>
        {window.innerWidth > 700 ? <Wide /> : null /* REPORT the condition */}
        {this.isClient ? window.innerWidth : 0 /* quiet: the documented pattern */}
        {this.isClient ? saved.theme : null /* quiet, and so is the getter */}
        {this.isClient && this.chart() /* quiet */}
        {typeof window !== "undefined" && window["devicePixelRatio"] /* REPORT */}
        {this.wide ? 1 : 2}
        {list(["a"], this.row)}
        {["a"].map((one) => one + self.innerHeight) /* quiet: a list may be empty */}
        {(() => window.pageXOffset)() /* REPORT called on the spot */}
        {this.props.format?.(window.scrollY) /* quiet: there may be nothing to call */}
        {this.width + this.guess + this.language + this.shownSaved}
        {this.isClient ? CHART : null}
        <button onclick={later}>{"x"}</button>
        <Layout>
          <Chart />
        </Layout>
        <ClientOnly>
          <Chart />
        </ClientOnly>
        <Frame>
          <Inner />
        </Frame>
        <Slotted header={<Chart />} />
        <Based />
        <Again />
        <Handed />
        <Own />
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

/** Hands its children to a component that keeps them until the browser. */
class Layout extends Component {
  render() {
    return (
      <div>
        <ClientOnly>{this.props.children}</ClientOnly>
      </div>
    );
  }
}

const CHART = <Chart />;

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
    const first = document.cookie.length; // REPORT it throws, and the line above never leaves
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

/** Shown behind a branch each time, and held first. */
class Holding extends Component {
  @state isClient = false;
  kept = <Chart />;
  tip = this.use(Tip, () => ({ content: <Chart /> }));

  held() {
    return <Chart />;
  }

  render() {
    const chart = <Chart />;
    const other = this.held();
    if (!this.isClient) return <Unwrapped>{<Chart />}</Unwrapped>;
    return [chart, other, this.kept];
  }
}

class Unwrapped extends Component {
  @state ready = false;
  render() {
    const { children } = this.props;
    return this.ready ? children : null;
  }
}

/** What crosses to the browser as the server has it. */
class Carried extends Component {
  @state filled = window.innerWidth; // quiet: the server writes another
  @state languages = navigator.languages ?? ["en"]; // quiet: an array is in the page
  @state saved: string[] = JSON.parse(window.localStorage?.getItem("s") ?? "[]"); // quiet: the same
  @state prefs: Record<string, string> = savedPrefs(); // quiet: an object
  form = this.use(Tip, () => ({ content: window.innerWidth })); // quiet: the hook shows it, or does not
  @created({ env: "server" }) fill() {
    this.filled = 800;
  }
  render() {
    return <p>{this.filled + String([this.languages, this.saved, this.prefs, this.form])}</p>;
  }
}

/** The same, through a helper. */
class CarriedByAHelper extends Component {
  @state filled = window.innerWidth; // quiet
  @created({ env: "server" }) fill() {
    this.set();
  }
  set() {
    this.filled = 800;
  }
  render() {
    return <p>{this.filled}</p>;
  }
}

/** What a reader saved, with a default: the server shows the default, and it is not in the page. */
class Themed extends Component {
  @state theme = window.localStorage?.getItem("theme") ?? "light"; // REPORT shown
  @state dark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false; // REPORT shown
  render() {
    return <p className={this.theme}>{this.dark}</p>;
  }
}

/** Read in the first render, and not in what it shows. */
class NotShown extends Component {
  @state isClient = false;
  tools = { width: window.innerWidth, save() {} }; // quiet: only a handler takes from it
  render() {
    const width = window.innerWidth; // quiet: shown behind the branch
    const height = window.innerHeight; // REPORT shown
    return (
      <div>
        <button onclick={this.tools.save}>save</button>
        {this.isClient ? width : height}
        {height}
        <ClientOnly>{window.scrollX}</ClientOnly>
        <ClientOnly>{window.localStorage.length /* REPORT it throws, whoever shows it */}</ClientOnly>
      </div>
    );
  }
}

/** Where a value goes after it is read: each of these is quiet, or loud, by its last use. */
class Followed extends Component {
  @state isClient = false;
  @state guarded = typeof window !== "undefined" ? window.outerWidth : 1024; // REPORT shown, and no guard
  taken = window.outerHeight; // REPORT shown, taken out of `this`
  first = window.devicePixelRatio; // REPORT shown through the next field
  second = this.first * 2;

  @compute get wide() {
    return window.innerWidth > 900; // quiet: only a wrapper that keeps its children has it
  }
  @compute get tall() {
    return window.innerHeight > 900; // REPORT shown
  }
  measured() {
    return window.scrollX; // quiet: its answer is used on a branch
  }
  render() {
    const { taken } = this;
    const width = window.innerWidth; // quiet: through two locals, to a branch
    const isWide = width > 900;
    const measured = this.measured();
    const height = window.innerHeight; // REPORT shown, through two locals
    const half = height / 2;
    console.log(window.scrollY); // quiet: nothing the page shows
    let saved = "";
    try {
      saved = localStorage.getItem("saved") ?? ""; // REPORT caught, and shown
    } catch {}
    try {
      localStorage.getItem("seen"); // quiet: caught, and shown nowhere
    } catch {}
    return (
      <div title={saved}>
        <ClientOnly>
          <p>{window.innerWidth}</p>
        </ClientOnly>
        <ClientOnly>{this.wide}</ClientOnly>
        <Draggable from={window.scrollX} to={window.scrollY /* REPORT its component shows it */} />
        {this.isClient ? isWide || measured : null}
        {half}
        {this.guarded + this.second + taken}
        {this.tall ? "tall" : "short"}
      </div>
    );
  }
}

/** The same again, by the name, the object, the call or the condition the value goes through. */
class Passing extends Component {
  @state isClient = false;
  @state plain = window.localStorage?.getItem("plain"); // REPORT the server has `undefined`, which stays behind
  layout = { width: window.innerWidth, height: window.innerHeight /* REPORT */, columns: 3 };
  filled = window.localStorage?.getItem("filled") ?? "light"; // REPORT the browser does not run `fill` again

  @created() fill() {
    this.filled = "dark";
  }
  static saved() {
    return localStorage.getItem("static"); // quiet: caught where it is called
  }
  static wide() {
    return window.outerWidth; // REPORT shown
  }
  arrow = () => window.outerHeight; // REPORT shown
  track() {
    if (window.innerWidth < 600) return; // quiet: nothing it decides is shown
    console.log("wide");
  }
  render() {
    this.track();
    try {
      Passing.saved();
    } catch {}
    const { columns } = this.layout;
    const { width } = window.screen; // REPORT it throws, whoever has `width`
    let label = "narrow";
    if (window.innerWidth > 900) label = "wide"; // REPORT it chooses the label
    const chart = <Showing width={window.innerWidth} />; // quiet: shown on a branch
    return (
      <div>
        <ClientOnly>
          <Showing width={window.innerWidth} />
        </ClientOnly>
        <Showing width={1} online={navigator.onLine /* REPORT a prop, not an event */} />
        <button onclick={() => this.open(width)}>{label}</button>
        {window.innerWidth > 900 && this.isClient ? "client" : null}
        {this.isClient ? chart : null}
        {columns}
        {this.layout.height}
        {this.plain}
        {this.filled}
        {Passing.wide()}
        {this.arrow()}
      </div>
    );
  }
  open(_width: number) {}
}

/** Hands its own prop on to itself. */
class Showing extends Component {
  render() {
    const child = <Showing width={this.props.width} />;
    return (
      <p title={this.props.online ? "on" : "off"}>
        {this.props.width}
        {this.props.deep ? child : null}
        <Tree width={window.scrollX /* quiet: it only goes round */} />
      </p>
    );
  }
}

class Tree extends Component {
  render() {
    return (
      <div>
        <Tree width={this.props.width} />
      </div>
    );
  }
}

class Chosen extends Component {
  render() {
    if (window.scrollX > 0) return <p>scrolled</p>; // REPORT it chooses what is shown
    return null;
  }
}

class Draggable extends Component {
  start = () => this.props.from;
  render() {
    const { to } = this.props;
    return <p onpointerdown={this.start}>{to}</p>;
  }
}

const itself: unknown = createRoutes(itself);

/** What a render only asks about is not on the page, and nor is what an installed wrapper may keep. */
class Asking extends Component {
  body() {
    return <Chart />;
  }
  render() {
    return this.body() ? (
      <div>
        <CarriedByAHelper />
        <Installed>
          <Chart />
        </Installed>
      </div>
    ) : null;
  }
}

class Widths extends Component {
  width = window.scrollX; // quiet: Fixed writes the one that is shown
  render() {
    return <p>{this.width}</p>;
  }
}

class Fixed extends Widths {
  width = 0;
}

/** A tree only the browser starts, over a table of its own. */
class Admin extends Component {
  render() {
    return <p>{window.innerWidth}</p>;
  }
}
const adminRoutes = createRoutes({ "/": <Admin /> });
class AdminApp extends Component {
  render() {
    return <RouteOutlet routes={adminRoutes} />;
  }
}
bootstrap(<AdminApp />, document.body);

const more = createRoutes({
  "/holding": <Holding />,
  "/carried": <Carried />,
  "/fixed": <Fixed />,
  "/themed": <Themed />,
  "/followed": <Followed />,
  "/chosen": <Chosen />,
  "/ways": <Ways />,
  "/handed": <Passing />,
  "/not-shown": <NotShown />,
  "/asking": <Asking />,
  "/helper": <CarriedByAHelper />,
});
const routes = createRoutes(more, { "/": <Page />, "/named": <Named /> });

class App extends Component {
  render() {
    return (
      <div>
        <RouteOutlet routes={routes} />
        <RouteOutlet routes={itself} />
      </div>
    );
  }
}

export async function serve(ready: boolean) {
  if (!ready) return undefined;
  let view = <Admin />;
  if (ready) view = <App />;
  await renderPage(view); // quiet: `Admin` may not be what is rendered
  return renderPage(<App />);
}

export { Unused };

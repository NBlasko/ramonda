import { Component } from "@ramonda/core";
import { createRoutes, Link, Router, RouteOutlet, route } from "@ramonda/router";
import { page, column, nav, link, card, title, tagline } from "./modules/ui/styles";
import { HomePage } from "./modules/home/HomePage";
import { AboutPage } from "./modules/about/AboutPage";
import { GreetingPage } from "./modules/greeting/GreetingPage";

// Each `@@( … )` is a style block: real CSS for one element, compiled to classes at build time.
// `$color.accent` and the rest are the tokens declared in ramonda.css.ts. The blocks are shared by
// every page below, so they are written once, here.

class NotFound extends Component {
  render() {
    return (
      <main className={card}>
        <h1 className={title}>Not found</h1>
        <p className={tagline}>No route matched this URL.</p>
      </main>
    );
  }
}

// The route table — shared by the client and the server. `createRoutes` remembers the exact
// paths in its type, and the registration below binds `<Link href>`, `route()` and `Navigator` to
// them, so a typo in a link is a compile error — in every file, which imports them from
// `@ramonda/router` and never from here. `entry-server.tsx` says which route renders how (static / ISR / per
// request).
export const routes = createRoutes({
  "/": <HomePage />,
  "/about": <AboutPage />,
  "/hello/:name": <GreetingPage />,
  "*": <NotFound />,
});

declare module "@ramonda/router" {
  interface Routes {
    app: typeof routes;
  }
}

/** The app shell: navigation that stays put, and the outlet that swaps as you move. */
export class App extends Component {
  router = this.use(Router);
  render() {
    return (
      <div className={page}>
        <div className={column}>
          <nav className={nav}>
            <Link className={link} href="/">
              Home
            </Link>
            <Link className={link} href="/about">
              About
            </Link>
            <Link className={link} href={route("/hello/:name", { name: "world" })}>
              Greet
            </Link>
          </nav>
          <RouteOutlet routes={routes} />
          <a className={link} href="https://ramonda.dev" target="_blank" rel="noreferrer">
            Read the docs →
          </a>
        </div>
      </div>
    );
  }
}

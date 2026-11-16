import { Component } from "@ramonda/core";
import { createRoutes, Link, Router, RouteOutlet, route } from "@ramonda/router";
import { HomePage } from "./modules/home/HomePage";
import { AboutPage } from "./modules/about/AboutPage";
import { GreetingPage } from "./modules/greeting/GreetingPage";

class NotFound extends Component {
  render() {
    return (
      <main className="card">
        <h1>Not found</h1>
        <p className="tagline">No route matched this URL.</p>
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
      <div className="app">
        <nav className="nav">
          <Link href="/">Home</Link>
          <Link href="/about">About</Link>
          <Link href={route("/hello/:name", { name: "world" })}>Greet</Link>
        </nav>
        <RouteOutlet routes={routes} />
        <a className="docs" href="https://ramonda.dev" target="_blank" rel="noreferrer">
          Read the docs →
        </a>
      </div>
    );
  }
}

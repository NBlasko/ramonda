import { Component, Head } from "@ramonda/core";
import { Navigator } from "@ramonda/router";
import { card, title, tagline } from "../ui/styles";

/** A per-request page: the `:name` param differs every time, so it renders on each request. */
export class GreetingPage extends Component {
  private nav = this.use(Navigator);
  // Below `nav` on purpose: field initialisers run in order, so reading `this.nav` above this
  // point would read the field before it exists.
  head = this.use(Head, (self: GreetingPage) => ({
    title: `Hello, ${self.nav.params("/hello/:name").name} — Ramonda`,
  }));
  render() {
    const { name } = this.nav.params("/hello/:name");
    return (
      <main className={card}>
        <h1 className={title}>Hello, {name}!</h1>
        <p className={tagline}>Rendered per request — its content depends on the URL.</p>
      </main>
    );
  }
}

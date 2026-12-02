import { Component, Head, state } from "@ramonda/core";
import { card, mark, title, tagline, button, hint } from "../ui/styles";

/** The home page — static: the same for everyone, so the build bakes it to a file. */
export class HomePage extends Component {
  /**
   * The page's title and description, in the HTML the server sends.
   *
   * Not decoration: server rendering earns its cost with readers who never run your JavaScript —
   * a crawler, a link preview, a reader mode — and what they see is what is in the file. A page
   * that sets its title on hydration has none for any of them.
   *
   * Each route sets its own. What a route leaves out comes from a `Head` above it in the tree, if the
   * app adds one; with none, the title is `index.html`'s and the rest is not written.
   */
  head = this.use(Head, () => ({
    title: "Home — Ramonda",
    description: "A server-rendered Ramonda app, prerendered at build time.",
  }));
  @state count = 0;
  increment(): void {
    this.count = this.count + 1;
  }
  render() {
    return (
      <main className={card}>
        <svg className={mark} viewBox="-32 -32 64 64" width="64" height="64" aria-hidden="true">
          <g fill="currentColor">
            <ellipse cx="0" cy="-14" rx="8.6" ry="14" />
            <ellipse cx="0" cy="-14" rx="8.6" ry="14" transform="rotate(72)" />
            <ellipse cx="0" cy="-14" rx="8.6" ry="14" transform="rotate(144)" />
            <ellipse cx="0" cy="-14" rx="8.6" ry="14" transform="rotate(216)" />
            <ellipse cx="0" cy="-14" rx="8.6" ry="14" transform="rotate(288)" />
          </g>
          <circle r="6.6" fill="#e9b44c" />
        </svg>
        <h1 className={title}>Ramonda</h1>
        <p className={tagline}>Server-rendered, then hydrated.</p>
        <button type="button" className={button} onclick={this.increment}>
          count is {this.count}
        </button>
        <p className={hint}>This page is prerendered at build time — pure static HTML.</p>
      </main>
    );
  }
}

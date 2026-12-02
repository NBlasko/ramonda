import { Component, Head } from "@ramonda/core";
import { card, title, tagline, hint } from "../ui/styles";

/** A second page, configured as ISR: baked, then rebaked on a timer — never per request. */
export class AboutPage extends Component {
  head = this.use(Head, () => ({ title: "About — Ramonda" }));
  render() {
    return (
      <main className={card}>
        <h1 className={title}>About</h1>
        <p className={tagline}>Rendered on the server, cached, and revalidated on a schedule (ISR).</p>
        <p className={hint}>Static content that can go stale — regenerated in the background.</p>
      </main>
    );
  }
}

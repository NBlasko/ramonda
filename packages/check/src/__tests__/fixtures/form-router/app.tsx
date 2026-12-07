import { Component } from "@ramonda/core";
import { Form } from "@ramonda/form";
import { HashLevel, Link, Link as To, RouteOutlet, Router } from "@ramonda/router";
import * as router from "@ramonda/router";
import { Link as Handed } from "./nav";
import * as nav from "./nav";

declare const value: string;

class Signup extends Component {
  form = this.use(Form, {});
  type = (): void => {};
  render() {
    return (
      <form onsubmit={this.form.submit}>
        {/* Not reported: the router's link renders an anchor and its children, and no field. */}
        <Link href="/terms">Terms</Link>
        {/* Not reported: the same, renamed on import. */}
        <To href="/help">Help</To>
        {/* Not reported: the same, through an app's own re-export. */}
        <Handed href="/faq">FAQ</Handed>
        {/* Not reported: the same, through a namespace import. */}
        <router.Link href="/about">About</router.Link>
        {/* Not reported: the same, through a namespace of an app's own re-export. */}
        <nav.Link href="/contact">Contact</nav.Link>
        {/* Not reported: a hash level renders its children where they stand. */}
        <HashLevel of="step">
          <span>step</span>
        </HashLevel>
        {/* REPORTED — a field inside a link is still inside the form. */}
        <Link href="/x">
          <input aria-label="inside a link" name="e" value={value} oninput={this.type} aria-invalid={false} />
        </Link>
        {/* REPORTED — an outlet renders a page, whose fields cannot be read from here. */}
        <RouteOutlet />
        {/* REPORTED — the router itself renders pages too. */}
        <Router>
          <span>pages</span>
        </Router>
      </form>
    );
  }
}

export { Signup };

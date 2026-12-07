import { Component } from "@ramonda/core";
import { Form } from "@ramonda/form";
import { Link } from "./ui";

/** An app's own `Link`, written under the router's name: it is not the router's. */
class Contact extends Component {
  form = this.use(Form, {});
  render() {
    return (
      <form onsubmit={this.form.submit}>
        {/* REPORTED — an app's own component called Link is not the router's. */}
        <Link href="/own" />
      </form>
    );
  }
}

export { Contact };

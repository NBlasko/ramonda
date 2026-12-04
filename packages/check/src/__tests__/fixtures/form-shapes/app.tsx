import { Component } from "@ramonda/core";
import * as rf from "@ramonda/form";
import { Form } from "@ramonda/form";

declare const value: string;

/**
 * Four ways a field reaches a `@ramonda/form` form, beside the one every rule already read (bug list #17).
 * Each field here lacks `name`, `onblur` and `aria-invalid`, and each is REPORTED.
 */

/** The control: the field written in the `<form>`. */
class Direct extends Component {
  form = this.use(Form, {});
  type = (): void => {};
  render() {
    return (
      <form onsubmit={this.form.submit}>
        <input aria-label="direct" value={value} oninput={this.type} />
      </form>
    );
  }
}

/** The form through a namespace import. */
class Namespaced extends Component {
  form = this.use(rf.Form, {});
  type = (): void => {};
  render() {
    return (
      <form onsubmit={this.form.submit}>
        <input aria-label="namespaced" value={value} oninput={this.type} />
      </form>
    );
  }
}

/** A field kept in a `const`, then placed in the form. */
class Held extends Component {
  form = this.use(Form, {});
  type = (): void => {};
  render() {
    const field = <input aria-label="held" value={value} oninput={this.type} />;
    return <form onsubmit={this.form.submit}>{field}</form>;
  }
}

/** A field a helper method renders, placed in the form. */
class Helped extends Component {
  form = this.use(Form, {});
  type = (): void => {};
  renderField() {
    return <input aria-label="helped" value={value} oninput={this.type} />;
  }
  render() {
    return <form onsubmit={this.form.submit}>{this.renderField()}</form>;
  }
}

/** A component that hands its children to one that places them in its form — written first, so
 * one pass over the files does not know that yet. */
class Outer extends Component<{ children?: unknown }> {
  render() {
    return <InForm>{this.props.children}</InForm>;
  }
}

/** A component that places its children in its form. */
class InForm extends Component<{ children?: unknown }> {
  form = this.use(Form, {});
  render() {
    return <form onsubmit={this.form.submit}>{this.props.children}</form>;
  }
}

/** Children through one wrapper — read already — and through two. */
class Wrapped extends Component {
  type = (): void => {};
  render() {
    return (
      <div>
        <InForm>
          <input aria-label="one wrapper" value={value} oninput={this.type} />
        </InForm>
        <Outer>
          <input aria-label="two wrappers" value={value} oninput={this.type} />
        </Outer>
      </div>
    );
  }
}

export { Direct, Namespaced, Held, Helped, Wrapped };

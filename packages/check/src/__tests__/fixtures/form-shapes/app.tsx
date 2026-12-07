import { Component } from "@ramonda/core";
import * as rf from "@ramonda/form";
import { Form } from "@ramonda/form";

declare const value: string;
declare const handlers: Record<string, unknown>;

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

/** A field spreading two of its props, read where it is used (bug list #18). */
class Two extends Component<{ a?: Record<string, unknown>; b?: Record<string, unknown> }> {
  render() {
    return (
      <input
        aria-label="two spreads"
        name="n"
        onblur={() => {}}
        aria-invalid={false}
        {...this.props.a}
        {...this.props.b}
      />
    );
  }
}

/** The same with a handler of its own, written before both spreads. */
class TwoHandled extends Component<{ a?: Record<string, unknown>; b?: Record<string, unknown> }> {
  type = (): void => {};
  render() {
    return (
      <input
        aria-label="two spreads, handled"
        name="n"
        value={value}
        oninput={this.type}
        onblur={() => {}}
        aria-invalid={false}
        {...this.props.a}
        {...this.props.b}
      />
    );
  }
}

/** A handler written as nothing between two spreads: the later spread can still hand one. */
class TwoAround extends Component<{ a?: Record<string, unknown>; b?: Record<string, unknown> }> {
  render() {
    return (
      <input
        aria-label="two spreads around a handler"
        name="n"
        onblur={() => {}}
        aria-invalid={false}
        {...this.props.a}
        oninput={undefined}
        {...this.props.b}
      />
    );
  }
}

/** One spread: the shape every rule already read. */
class One extends Component<{ b?: Record<string, unknown> }> {
  render() {
    return <input aria-label="one spread" name="n" onblur={() => {}} aria-invalid={false} {...this.props.b} />;
  }
}

/** Both spreads handed on from its own props, one level up. */
class TwoUp extends Component<{ x?: Record<string, unknown>; y?: Record<string, unknown> }> {
  render() {
    return <Two a={this.props.x} b={this.props.y} />;
  }
}

/** A spread that is not a prop beside one that is, after it and before it: either may carry the handler. */
class TwoExtra extends Component<{ a?: Record<string, unknown> }> {
  extra = handlers;
  render() {
    return (
      <>
        <input
          aria-label="extra after"
          name="n"
          onblur={() => {}}
          aria-invalid={false}
          {...this.props.a}
          {...this.extra}
        />
        <input
          aria-label="extra before"
          name="n"
          onblur={() => {}}
          aria-invalid={false}
          {...this.extra}
          {...this.props.a}
        />
      </>
    );
  }
}

/** A handler written as nothing between two spreads: it takes away the earlier spread's. */
class NothingBetween extends Component<{ a?: Record<string, unknown>; b?: Record<string, unknown> }> {
  render() {
    return (
      <input
        aria-label="nothing between"
        name="n"
        onblur={() => {}}
        aria-invalid={false}
        {...this.props.b}
        oninput={undefined}
        {...this.props.a}
      />
    );
  }
}

/** A handler written as nothing after both spreads: it takes away the later spread's too. */
class NothingAfter extends Component<{ a?: Record<string, unknown>; b?: Record<string, unknown> }> {
  render() {
    return (
      <input
        aria-label="nothing after both"
        name="n"
        onblur={() => {}}
        aria-invalid={false}
        {...this.props.a}
        {...this.props.b}
        oninput={undefined}
      />
    );
  }
}

class Spreads extends Component {
  form = this.use(Form, {});
  type = (): void => {};
  render() {
    return (
      <form onsubmit={this.form.submit}>
        {/* Not reported: the handler comes in the other spread. */}
        <Two a={{ oninput: this.type }} b={{ value }} />
        {/* REPORTED — a value with no handler in either. */}
        <Two a={{ value }} b={{ name: "x" }} />
        {/* REPORTED — the control: one spread, a value and no handler. */}
        <One b={{ value }} />
        {/* Not reported: the later spread hands the handler back. */}
        <TwoHandled a={{ oninput: undefined }} b={{ oninput: this.type }} />
        {/* REPORTED — the earlier spread takes the field's handler away, and nothing gives it back. */}
        <TwoHandled a={{ oninput: undefined }} b={{ name: "x" }} />
        {/* REPORTED — only as unreadable: it may carry the handler, so the value beside it is not. */}
        <Two a={handlers} b={{ value }} />
        {/* REPORTED — only as unreadable: it may hand the handler back, so the override is not. */}
        <TwoHandled a={{ oninput: undefined }} b={handlers} />
        {/* Not reported: the field writes its handler as nothing between them, and the second hands one. */}
        <TwoAround a={{ value }} b={{ oninput: this.type }} />
        {/* REPORTED — once, on the spread whose value the field ends with. */}
        <Two a={{ value }} b={{ value }} />
        {/* Not reported: one level up, the handler comes in the other spread. */}
        <TwoUp x={{ oninput: this.type }} y={{ value }} />
        {/* REPORTED — one level up, a value with no handler in either. */}
        <TwoUp x={{ value }} y={{ name: "z" }} />
        {/* Not reported: a spread that is not a prop may carry the handler, after the value or before it. */}
        <TwoExtra a={{ value }} />
        {/* REPORTED — the field takes the earlier spread's handler away, between the two. */}
        <NothingBetween a={{ value }} b={{ oninput: this.type }} />
        {/* REPORTED — the field takes the later spread's handler away, after both. */}
        <NothingAfter a={{ value }} b={{ oninput: this.type }} />
      </form>
    );
  }
}

export { Direct, Namespaced, Held, Helped, Wrapped, Spreads };

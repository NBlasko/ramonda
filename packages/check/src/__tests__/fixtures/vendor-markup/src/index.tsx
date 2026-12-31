import { type ComponentClassKind, Component, list, state } from "@ramonda/core";

type Props = { children?: unknown; href?: string; plain?: boolean; rows?: { id: string }[] };

/** A link around what it is given. */
class Anchor extends Component<Props> {
  render() {
    return <a href={this.props.href}>{this.props.children}</a>;
  }
}

/** The same class, given out under a type of its own. */
export const NavLink = Anchor as unknown as ComponentClassKind<Props>;

/** Has a link somewhere in it, and its children beside that. */
export class Teaser extends Component<Props> {
  render() {
    return (
      <article>
        <h2>
          <Anchor href="/more">more</Anchor>
        </h2>
        <section>{this.props.children}</section>
      </article>
    );
  }
}

/** A link or a button, as the app asks. */
export class Action extends Component<Props> {
  render() {
    if (this.props.href) return <a href={this.props.href}>{this.props.children}</a>;
    return <button type="button">{this.props.children}</button>;
  }
}

/** Two ways to render, and one tag either way. */
export class Row extends Component<Props> {
  @state open = false;
  render() {
    if (this.open) return <tr className="open">{this.props.children}</tr>;
    return <tr>{this.props.children}</tr>;
  }
}

/** Every row a list gives. */
export class Rows extends Component<{ rows: { id: string }[] }> {
  row(row: { id: string }) {
    return <Row key={row.id} />;
  }
  render() {
    return list(this.props.rows, this.row);
  }
}

export class Bullets extends Component<Props> {
  render() {
    return (
      <nav>
        <ul>{this.props.children}</ul>
      </nav>
    );
  }
}

/** Adds nothing around what it is given. */
export class Keep extends Component<Props> {
  render() {
    return <>{this.props.children}</>;
  }
}

/** Its children stand in several places, and what is wrong in one of them is wrong. */
export class Twice extends Component<Props> {
  render() {
    return (
      <div>
        <ul>{this.props.children}</ul>
        <ol>{this.props.children}</ol>
        <menu>
          <li>{this.props.children}</li>
        </menu>
      </div>
    );
  }
}

/** Shows markup it reads out of a method, a getter and a constant. */
export class Parts extends Component<Props> {
  get body() {
    return <tbody />;
  }
  head() {
    return <thead />;
  }
  render() {
    const caption = <caption>c</caption>;
    return (
      <>
        {caption}
        {this.head()}
        {this.body}
      </>
    );
  }
}

/** May show a row, if it is asked to. */
export class Maybe extends Component<Props> {
  render() {
    return this.props.plain && <tr />;
  }
}

/** Hands its children on in a spread where it has an address, and shows them in a button where it has none. */
export class Handed extends Component<Props> {
  render() {
    if (this.props.href) return <a {...this.props} />;
    return <button type="button">{this.props.children}</button>;
  }
}

/** The same through what is left of its props. */
export class Rest extends Component<Props> {
  render() {
    const { href, ...rest } = this.props;
    if (href) return <a {...rest} />;
    return <button type="button">{this.props.children}</button>;
  }
}

/** A spread beside children written out adds none of its own. */
export class Styled extends Component<Props> {
  render() {
    return <label {...this.props}>{this.props.children}</label>;
  }
}

/** Words, and a row beside them if it is asked to. */
export class Beside extends Component<Props> {
  render() {
    return (
      <>
        words
        {this.props.plain && <tr />}
      </>
    );
  }
}

/** Nothing until it is opened, and then a link. */
export class Guarded extends Component<{ plain?: boolean }> {
  render() {
    if (!this.props.plain) return null;
    return <Anchor href="/guarded" />;
  }
}

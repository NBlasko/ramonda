import { Component, Hook, state } from "@ramonda/core";

/** Shows what only a browser knows, in its first render. */
export class Chart extends Component {
  width = window.innerWidth;
  render() {
    return <p>{this.width}</p>;
  }
}

/** Not exported, and what the way through `Board` goes by. */
class Frame extends Component {
  render() {
    return (
      <figure>
        <Chart />
      </figure>
    );
  }
}

export class Board extends Component {
  render() {
    return <Frame />;
  }
}

/** Waits for the browser by itself, so any app may render it. */
export class SafeChart extends Component {
  @state isClient = false;
  render() {
    return this.isClient ? <Chart /> : <p>…</p>;
  }
}

export class Panel extends Component<{ title: string; children?: unknown }> {
  render() {
    return (
      <section>
        <h2>{this.props.title}</h2>
        {this.props.children}
      </section>
    );
  }
}

/** Hands its children on, to one that shows them. */
export class Card extends Component<{ children?: unknown }> {
  render() {
    return <Panel title="card">{this.props.children}</Panel>;
  }
}

/** Keeps its children until it is opened. */
export class Drawer extends Component<{ children?: unknown }> {
  @state open = false;
  render() {
    return <aside>{this.open ? this.props.children : null}</aside>;
  }
}

/** A server has no `matchMedia` to call. */
export class Media extends Hook {
  dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Mounts the hook above. */
export class Themed extends Component {
  media = this.use(Media);
  render() {
    return <p>themed</p>;
  }
}

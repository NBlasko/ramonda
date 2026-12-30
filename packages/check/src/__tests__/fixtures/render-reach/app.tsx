import { Component, bootstrap, compute, state } from "@ramonda/core";

declare const rows: string[];

/** Written where the rule looks: a write during the render, and a clock read. */
class Direct extends Component {
  @state n = 0;

  render() {
    this.n = 1;
    return (
      <div>
        <div>{Date.now()}</div>
      </div>
    );
  }
}

/**
 * A render that ARMS a deferred write, four ways — every one of them reported.
 *
 * The write does not happen during the render, which is the argument for leaving these alone, and
 * it is the wrong argument. Measured against the real runtime: `setTimeout(() => this.n += 1, 0)`
 * armed from a render and guarded to stop at 50 renders **51 times**, and unguarded it does not
 * stop; `addEventListener` in a render registered **6 listeners over 6 renders**, none removed.
 *
 * A render is an answer to a question. Arming an effect from it happens once per time the question
 * is asked, and the framework asks whenever it likes.
 */
class Deferred extends Component {
  @state n = 0;

  render() {
    setTimeout(() => {
      this.n = 1;
    }, 0);
    Promise.resolve().then(() => {
      this.n = 2;
    });
    queueMicrotask(() => {
      this.n = 3;
    });
    window.addEventListener("resize", () => {
      this.n = 4;
    });
    return (
      <div>
        <div>{this.n}</div>
      </div>
    );
  }
}

/** A callback that really does run now — the row builder. */
class Immediate extends Component {
  @state n = 0;

  render() {
    return (
      <div>
        <div>{rows.map(() => (this.n = 1))}</div>
      </div>
    );
  }
}

/** `render` written as an arrow FIELD, which is a property rather than a method. */
class ArrowRender extends Component {
  @state n = 0;

  render = () => {
    this.n = 1;
    return <div>{Date.now()}</div>;
  };
}

/** A `@compute` written as a METHOD, which core makes callable. */
class ComputedMethod extends Component {
  @state n = 0;

  @compute
  stamp() {
    return Date.now();
  }

  render() {
    return (
      <div>
        <div>{this.stamp()}</div>
      </div>
    );
  }
}

/** An expression in the markup, which runs during the render and is in no member body. */
class InlineInMarkup extends Component {
  render() {
    return (
      <div id={`x-${Date.now()}`}>
        <div>host</div>
      </div>
    );
  }
}

bootstrap(<Direct />, null);
bootstrap(<Deferred />, null);
bootstrap(<Immediate />, null);
bootstrap(<ArrowRender />, null);
bootstrap(<ComputedMethod />, null);
/** A row handed over by name: `this` is the component in an arrow, and in a method of it. */
class NamedRow extends Component {
  @state count = 0;
  @state other = 0;
  rows = [1, 2];

  /** Quiet: its `filter` keeps the handler and calls nothing. */
  menu = { filter: (_: () => void) => "menu" };
  toggle() {
    this.other = 1;
  }
  built(row: number) {
    this.other = row;
    return <li>{row}</li>;
  }

  render() {
    const row = (one: number) => {
      this.count = one;
      return <li>{one}</li>;
    };
    return (
      <ul>
        {this.rows.map(row)}
        {this.rows.map(this.built)}
        {this.menu.filter(this.toggle)}
      </ul>
    );
  }
}

bootstrap(<NamedRow />, null);
bootstrap(<InlineInMarkup />, null);

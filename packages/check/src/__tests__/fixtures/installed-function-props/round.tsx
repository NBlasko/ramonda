import { Component, created, state, type RamondaNode } from "@ramonda/core";
import { Footed, Grid } from "@acme/grid";

/** A promise kept, markup in an array or a call, and a component by another name. */

type Row = (id: number) => RamondaNode;

class Table extends Component<{ row: Row }> {
  render() {
    return <div>{this.props.row(1)}</div>;
  }
}
/** Adds nothing of its own. */
class MyGrid extends Grid {}
class Never extends Component {
  render() {
    return <p>{window.innerWidth}</p>;
  }
}
class Cells extends Component<{ row: Row }> {
  @state isOpen = false;
  render() {
    const cells = [this.props.row(1)];
    const [, ...more] = [<b>1</b>, ...cells, this.props.row(2)];
    return (
      <ul class={cells.length > 0 && more.length > 0 ? "some" : "none"}>
        {this.isOpen ? cells : null}
        {this.isOpen ? more : null}
      </ul>
    );
  }
}
class Panel extends Component<{ footer: () => RamondaNode }> {
  @state isOpen = false;
  render() {
    const footer = this.props.footer();
    return <div class={footer ? "with" : "without"}>{this.isOpen ? footer : null}</div>;
  }
}

/** Each fails in a promise nothing catches, but for the last two. */
class Loads extends Component {
  data = this.inAField();
  pending: unknown;
  late: Promise<unknown> | undefined;

  async inAField() {
    return localStorage.getItem("a").length; // BROWSER
  }
  async inALocal() {
    return localStorage.getItem("b").length; // BROWSER
  }
  async written() {
    return localStorage.getItem("c").length; // BROWSER
  }
  async caught() {
    return localStorage.getItem("d").length;
  }
  async caughtInAField() {
    return localStorage.getItem("e").length;
  }

  @created async go() {
    this.pending = this.written();
    const loading = this.inALocal();
    await loading;
  }
  async returnedOnTheSpot() {
    return localStorage.getItem("f").length; // BROWSER
  }
  async inAList() {
    return localStorage.getItem("g").length; // BROWSER
  }
  async afterALeave() {
    return localStorage.getItem("h").length;
  }
  async triedLater() {
    return localStorage.getItem("i").length;
  }
  async settled() {
    return localStorage.getItem("j").length;
  }
  @created onTheSpot() {
    (async () => {
      return this.returnedOnTheSpot();
    })();
  }
  @created async inOne() {
    const jobs = [this.inAList()];
    await Promise.all(jobs);
  }
  @created async leaves() {
    try {
      const loading = this.afterALeave();
      if (this.pending) return;
      await loading;
    } catch {}
  }
  @created async tries() {
    const loading = this.triedLater();
    try {
      await loading;
    } catch {}
    await Promise.allSettled([this.settled()]);
  }
  @created safely() {
    const loading = this.caught();
    loading.catch(() => {});
    this.late = this.caughtInAField();
    this.late.catch(() => {});
  }
  render() {
    return <p>loads</p>;
  }
}

export class Round extends Component {
  cache: Record<string, number> = {};
  width = 0;

  @created fill() {
    this.cache["k" + 1] = 1;
    const other = { arrow: () => <p>other</p> };
    other.arrow = () => <p>another</p>;
  }
  arrow = () => <p>{window.scrollX /* BROWSER */}</p>;

  mine() {
    return <p>{window.scrollY /* BROWSER */}</p>;
  }
  clock() {
    return <p>{Date.now() /* CLOCK */}</p>;
  }
  never() {
    return <Never />;
  }
  several() {
    return [<p>{window.pageYOffset /* BROWSER */}</p>];
  }
  /** Or nothing, as it ends there. */
  side() {
    if (window.innerHeight > 900) return <b>wide</b>; // BROWSER
  }
  /** Written and shown in one go. */
  both() {
    this.width = window.outerWidth; // BROWSER
    return <p>{this.width}</p>;
  }
  /** Either is there. */
  either() {
    return window.innerWidth > 900 ? <b>wide</b> : <p>narrow</p>;
  }
  orElse() {
    if (window.innerWidth > 900) return <b>wide</b>;
    return <p>narrow</p>;
  }
  orNothing() {
    return window.outerHeight > 900 ? <b>wide</b> : null; // BROWSER
  }

  render() {
    const items = [<li>{window.screen /* BROWSER */}</li>];
    const [one] = [<li>{window.visualViewport /* BROWSER */}</li>].concat(<li>x</li>);
    return (
      <section>
        {[...items, <li>x</li>]}
        {one}
        {[<li>{window.matchMedia /* BROWSER */}</li>].concat(<li>x</li>).reverse()}
        <Grid row={this.several} />
        <Panel footer={this.side} />
        <Loads />
        <Table row={this.arrow} />
        <MyGrid row={this.mine} />
        <MyGrid row={this.clock} />
        <Cells row={this.never} />
        <Table row={this.both} />
        <Panel footer={this.either} />
        <Footed footer={this.either} />
        <Panel footer={this.orElse} />
        <Panel footer={this.orNothing} />
        {[<b>1</b>].concat(<p>{window.pageXOffset /* BROWSER */}</p>)}
      </section>
    );
  }
}

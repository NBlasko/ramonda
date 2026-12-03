import { Component, bootstrap, compute, list, list as each } from "@ramonda/core";

const EMPTY: number[] = [];
function list2<T>(items: T[]): T[] {
  return items;
}

class Rounds extends Component<{ rounds: number[][]; items?: number[] }> {
  cell(n: number) {
    return <li>{n}</li>;
  }

  /** ✗ A row method: built on every render of the row — the trial's case. */
  round(r: number[]) {
    return (
      <ul>
        {list(
          r.filter((n) => n > 0),
          this.cell,
        )}
      </ul>
    );
  }

  /** ✓ Derived once, in a compute: the fix. */
  @compute get positive() {
    return this.props.rounds.map((r) => r.filter((n) => n > 0));
  }

  render() {
    const doubled = this.props.rounds.map((r) => r.length);
    return (
      <div>
        {/* ✗ in render, a builder method */}
        {list(this.props.rounds.slice(1), this.round)}
        {/* ✗ a fallback that builds */}
        {list(this.props.items ?? [], this.cell)}
        {/* ✗ a local one line up */}
        {list(doubled, this.cell)}
        {/* ✗ core's list under another name */}
        {each([1, 2, 3], this.cell)}
        {/* ✓ the compute */}
        {list(this.positive, this.round)}
        {/* ✓ a prop as it came */}
        {list(this.props.rounds, this.round)}
        {/* ✓ a module constant */}
        {list(EMPTY, this.cell)}
        {/* ✓ an app's own function of another name */}
        {list2([1, 2])}
      </div>
    );
  }
}

bootstrap(<Rounds rounds={[]} />, document.body);

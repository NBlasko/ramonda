import { Component, bootstrap, compute, list as coreList } from "@ramonda/core";

/** An app's own function called `list`: not core's, so not this rule's. */
function list<T>(items: T[], each: (item: T) => unknown): unknown[] {
  return items.map(each);
}

export class Own extends Component<{ rounds: number[] }> {
  cell(n: number) {
    return <li>{n}</li>;
  }

  /** ✓ core's list inside a compute: built once per change, which is the fix. */
  @compute get rows() {
    return coreList(
      this.props.rounds.filter((n) => n > 0),
      this.cell,
    );
  }

  render() {
    return (
      <div>
        {list(
          this.props.rounds.filter((n) => n > 0),
          this.cell,
        )}
        {this.rows}
      </div>
    );
  }
}

bootstrap(<Own rounds={[]} />, document.body);

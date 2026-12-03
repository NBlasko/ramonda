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

  /** A field: built once, when the component is made. */
  private fixed = coreList([1, 2, 3], this.cell);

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

/** A field that holds a function: the function runs on every call, so its list is reported. */
export class Arrow extends Component<{ rounds: number[][] }> {
  cell(n: number) {
    return <li>{n}</li>;
  }

  rowOf = (r: number[]) =>
    coreList(
      r.filter((n) => n > 0),
      this.cell,
    );

  render() {
    return <div>{coreList(this.props.rounds, this.rowOf)}</div>;
  }
}

import { Component, state } from "@ramonda/core";

const KEY = "count";

/** Reported, three times: a private name, a computed one, a static field. */
export class Shapes extends Component {
  @state #hidden = 0;
  @state [KEY] = 0;
  @state static shared = 0;
  render() {
    return <div />;
  }
}

/** Not reported: a TypeScript `private` field is a plain name when it runs. */
export class Private extends Component {
  @state private count = 0;
  @state open = false;
  render() {
    return <div />;
  }
}

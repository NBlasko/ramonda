import { Component } from "@ramonda/core";

/** Not reported: an `Object` and a `structuredClone` of the module's own are not the platform's. */
const Object = { assign: (..._: unknown[]) => undefined };
const structuredClone = (value: unknown) => value;
export class OwnNames extends Component {
  copy() {
    Object.assign({}, this);
    return structuredClone(this);
  }
  render() {
    return <div />;
  }
}

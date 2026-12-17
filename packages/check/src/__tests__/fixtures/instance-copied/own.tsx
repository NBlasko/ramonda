import { Component } from "@ramonda/core";

/** Not reported: an `Object`, `structuredClone`, `JSON` and `Reflect` of the module's own are not the platform's. */
const Object = { assign: (..._: unknown[]) => undefined };
const structuredClone = (value: unknown) => value;
const JSON = { stringify: (_: unknown) => "" };
const Reflect = { ownKeys: (_: unknown) => [], deleteProperty: (..._: unknown[]) => true };
/** A name an object literal inherits from `Object.prototype`, and nothing the rule reads. */
const toString = { keys: (_: unknown) => [] };
export class OwnNames extends Component {
  copy() {
    Object.assign({}, this);
    JSON.stringify(this);
    Reflect.ownKeys(this);
    Reflect.deleteProperty(this, "x");
    toString.keys(this);
    return structuredClone(this);
  }
  render() {
    return <div />;
  }
}

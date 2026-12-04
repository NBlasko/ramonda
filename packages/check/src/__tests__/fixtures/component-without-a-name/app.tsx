import { Component, ErrorBoundary, Hook, Listener, ServerRedirect, state } from "@ramonda/core";

// ✗ a component as a class expression, with or without its own name
export const Card = class extends Component {};
export const Named = class Named extends Component {};
// ✗ a hook as a class expression, from core's Hook and from one of core's hooks
export const Counter = class extends Hook {};
export const OnKey = class extends Listener {};
// ✗ through a component core ships, and through a base of the app's
export const Guard = class extends ErrorBoundary {};
class AppBase extends Component {}
export const Sub = class extends AppBase {};
// ✗ returned by a factory
export function make() {
  return class extends Component {};
}

// ✓ declared
export class Declared extends Component {}
// ✓ not a component or a hook
export const Plain = class {};
export const Failure = class extends Error {};
class Local {}
export const FromLocal = class extends Local {};
// ✓ one of core's classes that is neither a component nor a hook
export const Redirect = class extends ServerRedirect {};

// ✓ what the report advises for a factory: declared inside it, and read like any other component
export function makeDeclared() {
  class Made extends Component {
    @state x = 0;
    render() {
      this.x = 1;
      return <p>{this.x}</p>;
    }
  }
  return Made;
}

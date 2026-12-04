import { Component, createRef, state } from "@ramonda/core";

/** A base whose render sends a field an edit, and two subclasses that inherit that render. */
class RBase extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  render() {
    this.box.current?.click();
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}
export class RSubA extends RBase {}
export class RSubB extends RBase {}
export { RBase };

import { afterEach, expect, test } from "vitest";
import { Active, Component, bootstrap, state, unmount } from "../../index";
import { flushSync } from "../../testing";

/**
 * `Active` is used as it is, in every build (RMD065): it reads its value itself and builds no props, so a
 * subclass's `this.props` would hold its first value and nothing after. Production, where no diagnostic is
 * printed, throws as development does.
 */

const containers: HTMLElement[] = [];

afterEach(() => {
  for (const container of containers.splice(0)) {
    unmount(container);
    container.remove();
  }
});

function container(): HTMLElement {
  const element = document.createElement("div");
  document.body.appendChild(element);
  containers.push(element);
  return element;
}

test("a class that extends Active throws in production", () => {
  class Selection extends Active {}
  class Table extends Component {
    @state selected = 1;
    selection = this.use(Selection, () => ({ value: this.selected }));
    render() {
      return <p>{this.selection.is(1) ? "one" : "other"}</p>;
    }
  }
  expect(() => bootstrap(<Table />, container())).toThrow(/^\[RMD065\] Selection extends Active/);
});

test("Active itself is made in production", () => {
  class Table extends Component {
    @state selected = 1;
    selection = this.use(Active, () => ({ value: this.selected }));
    render() {
      return <p>{this.selection.is(1) ? "one" : "other"}</p>;
    }
  }
  const element = container();
  bootstrap(<Table />, element);
  flushSync();
  expect(element.textContent).toBe("one");
});

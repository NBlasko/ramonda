import { afterEach, expect, test } from "vitest";
import { Component, bootstrap, list, state, unmount } from "../../index";
import { flushSync } from "../../testing";
import { ListEngine } from "../../helpers/listEngine";

/**
 * One pass of a list at a time, in every build (RMD066): renders run from a row's callback would build that
 * list again inside its own build. Production, where no diagnostic is printed, throws as development does.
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

test("flushSync from a row's callback throws in production", () => {
  class Table extends Component {
    @state rows = [1, 2];
    row(n: number) {
      flushSync();
      return <li key={n}>{n}</li>;
    }
    render() {
      return <ul>{list(this.rows, this.row)}</ul>;
    }
  }
  expect(() => bootstrap(<Table />, container())).toThrow(/^\[RMD066\] flushSync\(\) ran from a list row/);
});

test("a list built inside its own build throws in production", () => {
  const engine = new ListEngine<number>();
  const host = { reBuild() {}, name: "Table" };
  const builder = (n: number) => {
    if (n === 1) engine.build({ each: [3], builder }, host, undefined);
    return <li key={n}>{n}</li>;
  };
  expect(() => engine.build({ each: [1, 2], builder }, host, undefined)).toThrow(/^\[RMD066\] A list was built again/);
});

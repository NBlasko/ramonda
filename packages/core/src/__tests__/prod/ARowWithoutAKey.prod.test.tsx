import { afterEach, expect, test } from "vitest";
import { Component, bootstrap, list, unmount } from "../../index";

/**
 * A list row without a key throws in production as in development (RMD067): without a key a row has nothing the DOM
 * match can find its node by, and a shipped build guesses no more than a development one.
 */

const containers: HTMLElement[] = [];

afterEach(() => {
  for (const container of containers.splice(0)) {
    unmount(container);
    container.remove();
  }
});

test("a row without a key throws in production", () => {
  expect(__DEV__).toBe(false);
  class Table extends Component {
    rows = [{ id: 1 }];
    row(row: { id: number }) {
      return <li>{row.id}</li>;
    }
    render() {
      return <ul>{list(this.rows, this.row)}</ul>;
    }
  }
  const element = document.createElement("div");
  document.body.appendChild(element);
  containers.push(element);
  expect(() => bootstrap(<Table />, element)).toThrow(/^\[RMD067\] A row rendered by Table has no key/);
});

test("a row whose key is the item object throws in production too", () => {
  class Table extends Component {
    rows = [{ id: 1 }, { id: 2 }];
    row(row: { id: number }) {
      return <li key={row as unknown as string}>{row.id}</li>;
    }
    render() {
      return <ul>{list(this.rows, this.row)}</ul>;
    }
  }
  const element = document.createElement("div");
  document.body.appendChild(element);
  containers.push(element);
  expect(() => bootstrap(<Table />, element)).toThrow(/^\[RMD067\] A row rendered by Table has an object for its key/);
});

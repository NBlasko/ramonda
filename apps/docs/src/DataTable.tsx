import { Component, compute, __h, list } from "@ramonda/core";
import type { ComponentChild, RamondaNode, VNode } from "@ramonda/core";

/** One cell. An array because a markdown cell is often several nodes — `a **b** c` is three. */
export type Cell = ComponentChild | readonly ComponentChild[];

interface DataTableProps {
  /** The header cells, in order. The first one names the row and is treated as its label. */
  columns: readonly Cell[];
  /** One entry per row, each as long as `columns`. Cells are vnodes, so they can hold links and code. */
  rows: readonly (readonly Cell[])[];
}

/** A heading with its column. */
interface Heading {
  cell: Cell;
  column: number;
}

/** A row, with its column headings alongside — everything one `<tr>` needs, and nothing more. */
interface Row {
  cells: readonly Cell[];
  labels: readonly string[];
}

const spread = (cell: Cell): ComponentChild[] => (Array.isArray(cell) ? [...cell] : [cell as ComponentChild]);

/**
 * A table that survives a narrow screen.
 *
 * A four-column reference table is unreadable on a phone, and the two usual answers are both bad: let
 * it scroll as one block and the reader loses which row they are on, or squeeze the columns and every
 * cell becomes two words per line.
 *
 * So below 700px a row becomes a card. The first cell — the thing being described — is a full-width
 * bar that stays put, and the rest scroll under it, each carrying its column heading in small type
 * above the value. The reader always knows which row they are reading and which column they are
 * looking at, and no text is squeezed.
 *
 * **The reflow is CSS, and the markup is one table.** The alternative is rendering two trees and
 * hiding one, which doubles the search index and reads the content twice to a screen reader. What
 * this component adds to the DOM is one attribute per cell: `data-label`, holding that column's
 * heading, which is the only thing CSS cannot derive on its own.
 *
 * A wide screen gets an ordinary `<table>` with none of that showing.
 */
export class DataTable extends Component<DataTableProps> {
  /**
   * The rows, each carrying the headings it needs.
   *
   * A `@compute`, and not an array built inside `render()`: `list()` reads `each` reactively and
   * drops every item's scope when it is handed a new array, so rebuilding it per render would throw
   * the whole table away on any unrelated re-render. A compute holds one array for as long as the
   * props it read stay put — which, for a table built from content, is always.
   */
  @compute private get items(): Row[] {
    const labels = this.props.columns.map(textOf);
    return this.props.rows.map((cells) => ({ cells, labels }));
  }

  /**
   * The headings, each with its column — its key: a heading is often empty, and two empty ones are two columns. A
   * table from content has a fixed set of columns, so the column's number is which column it is; it is a row's
   * position that must never be its key, and a row here is keyed by its text.
   */
  @compute private get headings(): Heading[] {
    return this.props.columns.map((cell, column) => ({ cell, column }));
  }

  private headerCell(heading: Heading): VNode {
    return __h("th", { key: heading.column }, ...spread(heading.cell));
  }

  render(): RamondaNode {
    return (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>{list(this.headings, this.headerCell)}</tr>
          </thead>
          <tbody>
            {list(this.items, (item) => (
              // A table from content has no id, so the row's own text is its key. Two rows with the
              // same text are reported as a duplicate key (RMD002) rather than silently swapped.
              <DataTableRow key={item.cells.map(textOf).join("\u0000")} item={item} />
            ))}
          </tbody>
        </table>
      </div>
    );
  }
}

/** A cell with the heading it carries — `null` for the first, which IS the heading — and its column, its key. */
interface LabelledCell {
  cell: Cell;
  label: string | null;
  column: number;
}

/** One `<tr>`: the first cell names the row, the rest carry their column's heading. */
class DataTableRow extends Component<{ item: Row }> {
  /**
   * The position is resolved HERE, where the data is, rather than in the row
   * mapper — which takes the item and nothing else on purpose. A mapper handed
   * its position has to be re-run whenever a row moves, and the position is the
   * one thing that must never become a row's identity. A cell's column is its key
   * all the same: the columns of a table from content never move.
   */
  @compute
  private get cells(): LabelledCell[] {
    const { cells, labels } = this.props.item;
    return cells.map((cell, column) => ({ cell, label: column === 0 ? null : (labels[column] ?? ""), column }));
  }

  render(): RamondaNode {
    return <tr>{list(this.cells, this.cell)}</tr>;
  }

  private cell(at: LabelledCell): VNode {
    return __h(
      "td",
      at.label === null ? { key: at.column } : { key: at.column, "data-label": at.label },
      ...spread(at.cell),
    );
  }
}

/** The visible text of a vnode subtree — a heading is short, and `data-label` takes a string. */
function textOf(child: Cell): string {
  if (child == null || typeof child === "boolean") return "";
  if (typeof child === "string" || typeof child === "number") return String(child);
  if (Array.isArray(child)) return (child as Cell[]).map(textOf).join("");
  // An element keeps its children on the vnode itself, a component (a link) in its attributes. Read
  // from `props`, which neither has, an inline `<code>` or a link was empty — a heading of code
  // labelled its cells with nothing, and rows that differed only there came out as one key, which
  // the duplicate-key report found.
  const element = child as { children?: unknown[]; attributes?: { children?: ComponentChild } };
  const children = element.children ?? element.attributes?.children;
  return children === undefined ? "" : textOf(children as Cell);
}

import {
  Component,
  ErrorBoundary,
  Hook,
  Listener,
  compute,
  createContext,
  list,
  memoized,
  persist,
  state,
} from "@ramonda/core";

interface Row {
  id: number;
  label: string;
  done: boolean;
}

declare class Navigator {
  path: string;
}

/** Core's `Active`, as far as this fixture needs it. */
declare class Active {
  is(key: unknown): boolean;
}

// ---------------------------------------------------------------- reported

/** The shape itself. */
export class Selected extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Reversed, and `!==`. A loose `==` / `!=` is left alone: `is` answers `===`, and would change it. */
export class EveryEquality extends Component {
  @state rows: Row[] = [];
  @state editing = 0;
  row(row: Row) {
    return (
      <li data-a={row.id === this.editing} data-b={this.editing !== row.id}>
        {row.label}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A loose equality is another question, and `Active` does not answer it: silent. */
export class LooseEquality extends Component {
  @state rows: Row[] = [];
  @state editing = 0;
  row(row: Row) {
    return (
      <li data-c={this.editing == row.id} data-d={row.id != this.editing}>
        {row.label}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A field of an object: `this.picked?.id`, and `this.picked.id`. */
export class ThroughAField extends Component {
  @state rows: Row[] = [];
  @state picked: Row | undefined = undefined;
  @state focused: Row = { id: 0, label: "", done: false };
  row(row: Row) {
    return (
      <li data-a={this.picked?.id === row.id} data-b={this.focused.id === row.id}>
        {row.label}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A prop of the component. */
export class AProp extends Component<{ current: number }> {
  @state rows: Row[] = [];
  row(row: Row) {
    return <li className={this.props.current === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A `@compute` and a getter. */
export class ComputeAndGetter extends Component {
  @state rows: Row[] = [];
  @state picked: Row | undefined = undefined;
  @compute get pickedId() {
    return this.picked?.id;
  }
  get firstId() {
    return this.rows[0]?.id;
  }
  row(row: Row) {
    return (
      <li data-a={this.pickedId === row.id} data-b={this.firstId === row.id}>
        {row.label}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A hook's state: the active link of a menu. */
export class AHook extends Component {
  @state rows: Row[] = [];
  route = this.use(Navigator) as Navigator;
  row(row: Row) {
    return <li className={this.route.path === row.label ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A local made from the row, and a destructured parameter. */
export class ThroughALocal extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row({ id, label }: Row) {
    const key = id;
    return <li className={this.selected === key ? "on" : ""}>{label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A method of the class that the row is handed to. */
export class ThroughAMethod extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  isSelected(id: number) {
    return this.selected === id;
  }
  row(row: Row) {
    return <li className={this.isSelected(row.id) ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/**
 * The same, in a `@memoized` helper: measured, every row runs again with the comparison there — and with
 * `is` there too, which a memo asks outside the row's build (bug list #7).
 */
export class ThroughAMemo extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  @memoized
  onOff(id: number) {
    return this.selected === id ? "on" : "off";
  }
  row(row: Row) {
    return <li className={this.onOff(row.id)}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** The memo one call further out: what it calls is read by the memo too (bug list #7). */
export class ThroughAMemoOnward extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  @memoized
  classFor(id: number) {
    return this.isOn(id) ? "on" : "off";
  }
  isOn(id: number) {
    return this.selected === id;
  }
  row(row: Row) {
    return <li className={this.classFor(row.id)}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** One helper reached straight from the row and through a memo: the memo's road still runs every row. */
export class ThroughAMemoAndStraight extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  @memoized
  classFor(id: number) {
    return this.isOn(id) ? "on" : "off";
  }
  isOn(id: number) {
    return this.selected === id;
  }
  row(row: Row) {
    return (
      <li aria-current={this.isOn(row.id)} className={this.classFor(row.id)}>
        {row.label}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A `switch` over the row, with the component's value in a `case`. */
export class InASwitch extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    switch (row.id) {
      case this.selected:
        return <li className="on">{row.label}</li>;
      default:
        return <li>{row.label}</li>;
    }
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** An inline callback: reported, and told to become a method. */
export class Inline extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  render() {
    return (
      <ul>
        {list(this.rows, (row: Row) => (
          <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>
        ))}
      </ul>
    );
  }
}

/** Two lists built by one row: one comparison, one report. */
export class TwoListsOneRow extends Component {
  @state rows: Row[] = [];
  @state done: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return (
      <div>
        <ul>{list(this.rows, this.row)}</ul>
        <ul>{list(this.done, this.row)}</ul>
      </div>
    );
  }
}

/** A class-field arrow as the row, and a row inherited from a base. */
export class ArrowRow extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row = (row: Row) => <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}
class TableBase extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
}
export class FromABase extends TableBase {
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

// ---------------------------------------------------------------- not reported

/** An inner binding that shadows the row's name is not the row. */
export class ShadowedName extends Component {
  @state rows: Row[] = [];
  @state others: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    let picked = "";
    for (const row of this.others) if (this.selected === row.id) picked = row.label;
    return <li data-picked={picked}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** An attribute named like the parameter is a name of a prop, not the row. */
declare function Cell(props: { row: number }): unknown;
export class AttributeNamedRow extends Component {
  @state rows: Row[] = [];
  @state picked: unknown = undefined;
  row(row: Row) {
    const cell = <Cell row={1} />;
    return <li data-same={cell === this.picked}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** The fix. */
export class WithActive extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  selection = this.use(Active, () => ({ value: this.selected })) as Active;
  row(row: Row) {
    return <li className={this.selection.is(row.id) ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** The row takes no part: one answer for every row. */
export class RowTakesNoPart extends Component {
  @state rows: Row[] = [];
  @state mode = "view";
  row(row: Row) {
    return <li className={this.mode === "edit" ? "editing" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Both sides from the row. */
export class BothFromTheRow extends Component {
  @state rows: Row[] = [];
  row(row: Row) {
    return <li className={row.done === true ? "done" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A plain field and `@persist`: nothing records the read, so a change runs nothing either way. */
export class NothingRecorded extends Component {
  @state rows: Row[] = [];
  limit = 3;
  @persist seen = 0;
  row(row: Row) {
    return (
      <li data-a={this.limit === row.id} data-b={this.seen === row.id}>
        {row.label}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A getter over a plain field, over `@persist`, or over nothing: no change of it can run a row. */
export class GettersThatCannotMove extends Component {
  @state rows: Row[] = [];
  plain = 1;
  @persist kept = 2;
  get chosen() {
    return this.plain;
  }
  get remembered() {
    return this.kept;
  }
  get mine() {
    return "me";
  }
  row(row: Row) {
    return (
      <li data-a={this.chosen === row.id} data-b={this.remembered === row.id} data-c={row.label === this.mine}>
        {row.label}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Order, a set, a call: `Active` answers equality only. */
export class NotEquality extends Component {
  @state rows: Row[] = [];
  @state rating = 0;
  @state chosen: number[] = [];
  row(row: Row) {
    return (
      <li data-a={row.id <= this.rating} data-b={this.chosen.includes(row.id)}>
        {row.label}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** In `render()`, outside a row: it runs once. */
export class OutsideARow extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  render() {
    return <p>{this.selected === this.rows[0]?.id ? "first" : "other"}</p>;
  }
}

/** A handler written inside the row runs on a click, not on a render. */
export class InAHandler extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  pick(row: Row) {
    return () => {
      if (this.selected === row.id) this.selected = 0;
    };
  }
  row(row: Row) {
    return <li onclick={() => (this.selected === row.id ? undefined : this.pick(row))}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Another core function is not a row builder. */
export class OtherCoreCall extends Component {
  @state selected = 0;
  pair = createContext({ n: 0 }, this.row);
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>rows</ul>;
  }
}

/** A hook's PLAIN field never moves; its `@state` does. Bug list #1: both were reported. */
class BoxHook extends Hook {
  current = 0;
}
class StateHook extends Hook {
  @state current = 0;
}
export class APlainHookField extends Component {
  @state rows: Row[] = [];
  box = this.use(BoxHook);
  live = this.use(StateHook);
  row(row: Row) {
    return (
      <li data-a={this.box.current === row.id} data-b={this.live.current === row.id}>
        {row.label}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Not a component: a plain class with a `props` field. Bug list #2: it was reported. */
export class NotAComponent {
  props = { current: 0 };
  rows: Row[] = [];
  row(row: Row) {
    return <li className={this.props.current === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A component through a base of the app's: still a component. */
class AppBase extends Component<{ current: number }> {}
export class ThroughAnAppBase extends AppBase {
  @state rows: Row[] = [];
  row(row: Row) {
    return <li className={this.props.current === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A base and a subclass both list over one inherited row: one comparison, one report. Bug list #5. */
class ListBase extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}
export class ListSub extends ListBase {
  render() {
    return <section>{list(this.rows, this.row)}</section>;
  }
}

/** A component through another of core's components: still a component. Found by review. */
export class ThroughErrorBoundary extends ErrorBoundary {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A `@state` made by a call to a class with plain fields: the state moves, whatever the class holds. Found by review. */
class Pointer {
  id = 0;
}
function make(of: typeof Pointer): Pointer {
  return new of();
}
export class AStateFromACall extends Component {
  @state rows: Row[] = [];
  @state picked = make(Pointer);
  row(row: Row) {
    return <li className={this.picked.id === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** A hook through one of core's hooks: not a component, and not read. Found by review. */
export class ThroughListener extends Listener {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Bug list #3: a class declared inside a method lists over ITS row, not the outer class's. */
export class NestedOuter extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  make() {
    class Inner extends Component {
      @state rows: Row[] = [];
      row(row: Row) {
        return <li>{row.label}</li>;
      }
      render() {
        return <ul>{list(this.rows, this.row)}</ul>;
      }
    }
    return Inner;
  }
  render() {
    return <p>{this.rows.length}</p>;
  }
}

/** Bug list #4: `list` calls a row as a plain function, so a `function` row's `this` is not the component. */
export class FunctionRow extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  render() {
    return (
      <ul>
        {list(this.rows, function (row: Row) {
          return <li className={(this as unknown as FunctionRow).selected === row.id ? "on" : ""}>{row.label}</li>;
        })}
      </ul>
    );
  }
}

/** Bug list #6: the value read through a local, destructured or named. */
export class LocalDestructure extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    const { selected } = this;
    return <li className={selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}
export class LocalAlias extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    const sel = this.selected;
    return <li className={sel === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Bug list #6: a comparison in a callback the row runs while it is built — and a handler, which it does not. */
interface Tagged {
  id: number;
  tags: number[];
}
export class InArrayCallback extends Component {
  @state rows: Tagged[] = [];
  @state selected = 0;
  row(row: Tagged) {
    return (
      <li
        className={row.tags.some((tag) => tag === this.selected) ? "on" : ""}
        onclick={() => row.tags.some((tag) => tag === this.selected)}
      >
        {row.id}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Bug list #6: the row handed over bound, or through a bracket. */
export class Bound extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row.bind(this))}</ul>;
  }
}
export class Bracket extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this["row"])}</ul>;
  }
}

/** Bug list #6: a `this` parameter is not the row. */
export class ThisParam extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(this: ThisParam, row: Row) {
    return <li className={this.selected === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Bug list #6: an overloaded helper, and one reached through `super`. */
export class Overloaded extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  isSel(id: number): boolean;
  isSel(id: string): boolean;
  isSel(id: number | string): boolean {
    return this.selected === id;
  }
  row(row: Row) {
    return <li className={this.isSel(row.id) ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}
class SelBase extends Component {
  @state rows: Row[] = [];
  @state picked = 0;
  isPicked(id: number) {
    return this.picked === id;
  }
}
export class SuperCall extends SelBase {
  override isPicked(id: number) {
    return super.isPicked(id);
  }
  row(row: Row) {
    return <li className={this.isPicked(row.id) ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Found by review: a destructure from a value of the component, not only from `this`. */
export class LocalFromProps extends Component<{ current: number }> {
  @state rows: Row[] = [];
  row(row: Row) {
    const { current: picked } = this.props;
    return <li className={picked === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/** Found by review: a destructured hook's plain field never moves, as when it is read in place (bug list #1). */
export class LocalFromAPlainHook extends Component {
  @state rows: Row[] = [];
  box = this.use(BoxHook);
  row(row: Row) {
    const { current } = this.box;
    return <li className={current === row.id ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

/**
 * A row that reads the value some other way too: `Active` would not stop the row reading it, so the
 * advice gains nothing and nothing is reported. Found when the docs site's own sidebar was reported.
 */
export class AlsoShown extends Component {
  @state rows: Row[] = [];
  @state selected = 0;
  row(row: Row) {
    return (
      <li className={this.selected === row.id ? "on" : ""}>
        {row.label} of {this.selected}
      </li>
    );
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}
export class AlsoAPrefix extends Component {
  @state rows: Row[] = [];
  @state path = "/";
  row(row: Row) {
    const here = this.path;
    return <li className={here === row.label || here.startsWith(`${row.label}/`) ? "on" : ""}>{row.label}</li>;
  }
  render() {
    return <ul>{list(this.rows, this.row)}</ul>;
  }
}

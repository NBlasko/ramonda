import { Hook } from "./Hook";
import { watchProp } from "./decorators";
import { State } from "../reactivity/State";
import { reactivityScope, trackerContainer } from "../reactivity/tracker";
import { detach } from "../helpers/constants";
import { ownerRuntime } from "../core/renderEnv";

/** What `Active` is given: the one value the rows compare their keys with. */
export interface ActiveProps {
  value: unknown;
}

/**
 * The signal one key is read through: `true` while the value is that key.
 *
 * It leaves the table when its last reader lets go, so the table holds the keys rows are showing
 * now — a list that was cleared leaves none behind. A reader that comes later makes the key again,
 * from the value as it is then.
 */
class KeySignal extends State<boolean> {
  constructor(
    value: boolean,
    private readonly keys: Map<unknown, KeySignal>,
    private readonly key: unknown,
  ) {
    super(value);
  }

  override [detach](id: number | string): void {
    super[detach](id);
    if (!this.heard && this.keys.get(this.key) === this) this.keys.delete(this.key);
  }
}

/**
 * Which row is the active one, answered so that a change runs only the rows whose answer changed.
 *
 * ```tsx
 * class Table extends Component {
 *   @state rows: Row[] = [];
 *   @state selected = 0;
 *   private active = this.use(Active, () => ({ value: this.selected }));
 *
 *   row(row: Row) {
 *     return <tr key={row.id} className={this.active.is(row.id) ? "danger" : ""}>…</tr>;
 *   }
 *
 *   render() {
 *     return <tbody>{list(this.rows, this.row)}</tbody>;
 *   }
 * }
 * ```
 *
 * `this.active.is(row.id)` is `this.selected === row.id`, and differs in what a row is subscribed
 * to. A row comparing `this.selected` itself reads `selected`, so every row runs again when it moves.
 * A row calling `is` reads one signal of its own key, and a move from `a` to `b` changes two of
 * them: the row of `a` and the row of `b` run, and the rest stay as they are.
 *
 * `value` is whatever the props callback returns — a `@state` field, a `@compute`, a prop, a field
 * of an object (`this.selected?.id`) — and the comparison is `===`, so `is(NaN)` is `false`.
 *
 * A read nothing records — an event handler, a server render — compares, and makes no signal.
 */
export class Active extends Hook<ActiveProps> {
  /** The value the keys were last set for. */
  private current: unknown;
  private readonly keys = new Map<unknown, KeySignal>();

  constructor(...args: ConstructorParameters<typeof Hook<ActiveProps>>) {
    super(...args);
    this.current = args[1].value;
  }

  /** Whether the value is `key`, read so that only a change of this answer runs the reader again. */
  is(key: unknown): boolean {
    // NaN equals nothing, itself included.
    if (key !== key) return false;
    if (
      (trackerContainer.current === null && reactivityScope.currentEffect === null) ||
      ownerRuntime(this).env === "server"
    ) {
      return this.current === key;
    }
    let signal = this.keys.get(key);
    if (signal === undefined) {
      signal = new KeySignal(this.current === key, this.keys, key);
      this.keys.set(key, signal);
    }
    return signal.get();
  }

  @watchProp((props: ActiveProps) => props.value)
  protected moved(): void {
    const next = this.props.value;
    const before = this.current;
    if (next === before) return;
    this.current = next;
    this.keys.get(before)?.set(false);
    this.keys.get(next)?.set(true);
  }
}

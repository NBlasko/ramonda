import { Component, destroyed, list, state } from "@ramonda/core";

/**
 * The caret in a controlled field, for the eye rather than for a test.
 *
 * Assigning `.value` drops the caret to the end of the field. jsdom implements `selectionStart`, so
 * the fix is covered by tests — but whether a real browser resets the caret in exactly the same
 * places is not something jsdom can answer. This page is where that is checked.
 *
 * **What to do, per field: click in the MIDDLE of the text, type a character, and watch where the
 * next one lands.** The readout under each field shows where the caret ended up.
 */
class Watched extends Component<{
  id: string;
  title: string;
  hint: string;
  rewrite: (text: string) => string;
  start: string;
}> {
  @state text = this.props.start;
  @state caret = 0;
  @state length = 0;

  onInput(event: Event) {
    const field = event.target as HTMLInputElement;
    this.text = this.props.rewrite(field.value);
    // Read after the render, which is where the caret has landed.
    queueMicrotask(() => {
      this.caret = field.selectionStart ?? -1;
      this.length = field.value.length;
    });
  }

  render() {
    return (
      <section style={{ margin: "0 0 1.5rem", padding: "0.75rem", border: "1px solid #ccc" }}>
        <h3 style={{ margin: "0 0 0.25rem" }}>{this.props.title}</h3>
        <p style={{ margin: "0 0 0.5rem", fontSize: "0.9em", color: "#555" }}>{this.props.hint}</p>
        <input
          id={this.props.id}
          value={this.text}
          oninput={this.onInput}
          style={{ fontSize: "1.2rem", padding: "0.35rem", width: "20rem" }}
        />
        <p style={{ margin: "0.5rem 0 0", fontFamily: "monospace" }}>
          caret {String(this.caret)} of {String(this.length)}
        </p>
      </section>
    );
  }
}

const group = (text: string) => text.replace(/\D/g, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
/**
 * Beside `group`, and for the reason `group` is already here: a `rewrite` written in the markup
 * is a new function every render, so `<Watched>` can never compare its props equal.
 */
const same = (text: string) => text;
const upper = (text: string) => text.toUpperCase();

/**
 * Focus across a reorder, which is the caret's neighbour and a different loss.
 *
 * Moving a node means removing and re-inserting it, and a removed node is blurred. Everything else
 * about the row survives — its text, its caret, its state — so the only sign is that typing stops
 * doing anything. `document.activeElement` is shown live, because that is the thing to watch.
 */
class Reorderable extends Component {
  @state rows = [
    { id: "a", label: "first" },
    { id: "b", label: "second" },
    { id: "c", label: "third" },
  ];
  @state active = "—";
  @state rotating = false;
  private timer: number | undefined;

  track() {
    const node = document.activeElement as HTMLElement | null;
    this.active = node && node.id ? node.id : (node?.nodeName ?? "—");
  }

  shuffle() {
    const [head, ...rest] = this.rows;
    this.rows = [...rest, head];
    queueMicrotask(() => this.track());
  }

  /**
   * A button STEALS the focus the moment it is pressed, and then there is nothing in the list to
   * keep — which is what the first version of this page measured without meaning to. Preventing the
   * default on `mousedown` is what stops a control taking focus, so the field the reader is typing
   * in still has it when the rows move.
   */
  keepFocusOnTheField(event: Event) {
    event.preventDefault();
  }

  /** Rotates on its own, so the reader never has to touch anything but the field. */
  auto() {
    this.rotating = !this.rotating;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.rotating) this.timer = setInterval(() => this.shuffle(), 1500) as unknown as number;
  }

  /** Leaving the page with rotation on would leave the interval reordering a component that is gone. */
  @destroyed
  stop() {
    clearInterval(this.timer);
  }

  render() {
    return (
      <section style={{ margin: "0 0 1.5rem", padding: "0.75rem", border: "1px solid #ccc" }}>
        <h3 style={{ margin: "0 0 0.25rem" }}>5 — focus across a reorder</h3>
        <p style={{ margin: "0 0 0.5rem", fontSize: "0.9em", color: "#555" }}>
          Click into one of these, type something, then press Rotate. Keep typing without clicking: the letters should
          go on landing in the same field.
        </p>
        {list(this.rows, (row) => (
          <div key={row.id} style={{ margin: "0 0 0.35rem" }}>
            <input
              id={`row-${row.id}`}
              placeholder={row.label}
              onfocus={this.track}
              style={{ fontSize: "1.1rem", padding: "0.3rem", width: "16rem" }}
            />
          </div>
        ))}
        <button
          type="button"
          onclick={this.shuffle}
          onmousedown={this.keepFocusOnTheField}
          style={{ marginTop: "0.4rem" }}
        >
          Rotate
        </button>
        <button
          type="button"
          onclick={this.auto}
          onmousedown={this.keepFocusOnTheField}
          style={{ marginTop: "0.4rem", marginLeft: "0.4rem" }}
        >
          {this.rotating ? "Stop" : "Rotate every 1.5s"}
        </button>
        <p style={{ margin: "0.5rem 0 0", fontFamily: "monospace" }}>focus: {this.active}</p>
      </section>
    );
  }
}

export class CaretPage extends Component {
  render() {
    return (
      <div style={{ padding: "1rem", maxWidth: "40rem" }}>
        <h2>The caret in a controlled field</h2>
        <p>
          Click in the MIDDLE of each field, type a character, then type another. Watch whether the second one lands
          beside the first or jumps to the end.
        </p>

        <Watched
          id="echo"
          title="1 — the model echoes the input"
          hint="Nothing is written, so nothing can move the caret. Expect it to stay where you typed."
          start="abcdef"
          rewrite={same}
        />

        <Watched
          id="upper"
          title="2 — the model rewrites, same length"
          hint="Uppercased. The value changes, so it IS written — and the caret should still stay."
          start="ABCDEF"
          rewrite={upper}
        />

        <Watched
          id="money"
          title="3 — the model rewrites and the length changes"
          hint="Grouped with commas. This one is NOT fixed on purpose: the caret goes to the end, and an app that formats has to place it itself."
          start="1234567"
          rewrite={group}
        />

        <Watched
          id="numeric"
          title="4 — a field with no caret at all"
          hint="type=number, where setSelectionRange throws. Nothing to keep; it must simply not break."
          start="1"
          rewrite={same}
        />

        <Reorderable />
      </div>
    );
  }
}

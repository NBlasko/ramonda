import {
  Component,
  ErrorBoundary,
  Select,
  TextArea,
  createRef,
  createRef as makeRef,
  created,
  destroyed,
  mounted,
  state,
  updated,
  watchProp,
} from "@ramonda/core";

declare const kind: string;
declare const later: (run: () => void) => void;
declare const event: Event;
const INPUT = "input";
const NONE = undefined;
const READY = "app:ready";

/* ---- Reported ---- */

class ClicksABoxOnMount extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.box.current?.click(); // REPORT click box
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

class DispatchesInputOnUpdate extends Component {
  @state text = "";
  field = createRef<HTMLInputElement>();
  @updated
  again() {
    this.field.current!.dispatchEvent(new InputEvent(INPUT, { bubbles: true })); // REPORT dispatch input
  }
  render() {
    return <input aria-label="t" ref={this.field} value={this.text} oninput={() => {}} />;
  }
}

class WritesTheValueInAHelper extends Component {
  @state text = "";
  field = createRef<HTMLTextAreaElement>();
  @mounted
  start() {
    this.fill();
  }
  fill() {
    const area = this.field.current!;
    area.value = "x"; // REPORT write field
  }
  render() {
    return <TextArea aria-label="t" ref={this.field} value={this.text} oninput={() => {}} />;
  }
}

/** `.value` and `.checked` on fields no model holds are the element's own: only the held box is a write. */
class WritesFieldsWithNoModel extends Component {
  @state on = false;
  hidden = createRef<HTMLInputElement>();
  loose = createRef<HTMLInputElement>();
  free = createRef<HTMLInputElement>();
  held = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.hidden.current!.value = "token";
    this.loose.current!.value = "x";
    this.free.current!.checked = true;
    this.held.current!.checked = true; // REPORT write held box
  }
  render() {
    return (
      <div>
        <input type="hidden" ref={this.hidden} value="t" />
        <input aria-label="l" ref={this.loose} value={undefined} />
        <input type="checkbox" aria-label="f" ref={this.free} />
        <input type="checkbox" aria-label="h" ref={this.held} checked={this.on} onchange={() => {}} />
      </div>
    );
  }
}

/** A `#private` helper is entered from commit work as any method is. */
class ClicksABoxInAPrivateHelper extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.#fill();
  }
  #fill() {
    this.box.current?.click(); // REPORT click in a private helper
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.picked} />;
  }
  picked() {}
}

/** An event dispatched at a field this class renders is an edit, whether or not a model holds it. */
class DispatchesAtAFieldWithNoModel extends Component {
  field = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.field.current!.dispatchEvent(new Event("input")); // REPORT dispatch at a field with no model
  }
  render() {
    return <input aria-label="t" ref={this.field} oninput={this.typed} />;
  }
  typed() {}
}

/** A label of a text area only moves the focus; a box's `.value` and a text field's `.checked` are no model. */
class TouchesNoModel extends Component {
  @state on = false;
  @state text = "";
  label = createRef<HTMLLabelElement>();
  box = createRef<HTMLInputElement>();
  field = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.label.current?.click();
    this.box.current!.value = "yes";
    this.field.current!.checked = true;
  }
  render() {
    return (
      <div>
        <label ref={this.label} for="notes">
          Notes
        </label>
        <TextArea id="notes" aria-label="n" value={this.text} oninput={this.typed} />
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.typed} />
        <input aria-label="f" ref={this.field} value={this.text} oninput={this.typed} />
      </div>
    );
  }
  typed() {}
}

/**
 * An `async` hook is read whole: whether a statement runs before an `await` or after it depends on values,
 * so an edit anywhere in it is reported — inside a `try`, after an `if` that awaits, past the `await`.
 */
class AwaitsBeforeTheEdit extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  api: { open(): void } | undefined;
  @mounted
  async start() {
    try {
      await this.load();
      this.box.current?.click(); // REPORT click past an await in a try
    } catch {}
  }
  @mounted
  async later() {
    try {
      this.box.current?.click(); // REPORT click before the await in a try
      await this.load();
    } catch {}
    this.box.current?.click(); // REPORT click after a try
  }
  @mounted
  async ready() {
    if (await this.load()) {
    }
    this.box.current?.click(); // REPORT click after an if that awaits
  }
  @mounted
  keep() {
    // Only kept: it runs where it is called.
    this.api = {
      // @ts-expect-error — the object's own `this`; what the rule reads is that the method is only kept
      open() {
        this.box.current?.click();
      },
    };
  }
  async load() {
    return true;
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.picked} />;
  }
  picked() {}
}

/** Elements a query finds, however they are taken from its list, are fields an edit may reach. */
class DispatchesAtQueriedFields extends Component {
  root = createRef<HTMLDivElement>();
  @mounted
  start() {
    const root = this.root.current!;
    root.querySelectorAll("input").item(0).dispatchEvent(new Event("input")); // REPORT item of a query
    root.getElementsByTagName("input")[0].dispatchEvent(new Event("input")); // REPORT by tag name
    root.getElementsByClassName("field")[0].dispatchEvent(new Event("change")); // REPORT by class name
    for (const each of root.querySelectorAll("input")) {
      each.dispatchEvent(new Event("input")); // REPORT each of a query, in a loop
    }
    root.querySelectorAll("input").forEach((element) => {
      element.dispatchEvent(new Event("input")); // REPORT each of a query, in a forEach
    });
  }
  render() {
    return <div ref={this.root} />;
  }
}

/** A ref made with an arrow callback: core calls it with the element as it attaches it. */
class ClicksThroughARefArrow extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>((node) => {
    node?.click(); // REPORT click in a ref's arrow callback
  });
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.picked} />;
  }
  picked() {}
}

/** A ref made with a method as its callback. */
class ClicksThroughARefMethod extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>(this.attached);
  attached(node: HTMLInputElement | null) {
    node?.click(); // REPORT click in a ref's method callback
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.picked} />;
  }
  picked() {}
}

/** An `input` or a `change` at a label edits nothing; a click at a label of a `Select` only moves the focus. */
class TouchesLabels extends Component {
  @state on = false;
  @state size = "m";
  boxLabel = createRef<HTMLLabelElement>();
  selectLabel = createRef<HTMLLabelElement>();
  @mounted
  start() {
    this.boxLabel.current?.dispatchEvent(new Event("change"));
    this.selectLabel.current?.click();
  }
  render() {
    return (
      <div>
        <label ref={this.boxLabel}>
          <input type="checkbox" aria-label="b" checked={this.on} onchange={this.picked} />
        </label>
        <label ref={this.selectLabel}>
          Size
          <Select aria-label="s" value={this.size} onchange={this.picked}>
            <option value="m">m</option>
          </Select>
        </label>
      </div>
    );
  }
  picked() {}
}

/** A ref on a held box in one branch and a free one in the other holds what either does. */
class WritesARefOnTwoElements extends Component {
  @state on = false;
  @state edit = true;
  @state text = "";
  b = createRef<HTMLInputElement>();
  r = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.b.current!.checked = true; // REPORT write held box in a branch
    this.r.current!.value = "x"; // REPORT write a value beside checked={NONE}
  }
  render() {
    return (
      <div>
        {this.edit ? (
          <input type="checkbox" aria-label="b" ref={this.b} checked={this.on} onchange={() => {}} />
        ) : (
          <input type="checkbox" aria-label="b" ref={this.b} />
        )}
        <input type={kind} aria-label="r" ref={this.r} checked={NONE} value={this.text} oninput={() => {}} />
      </div>
    );
  }
}

class ClicksALabel extends Component {
  @state on = false;
  label = createRef<HTMLLabelElement>();
  @mounted
  start() {
    this.label.current!.dispatchEvent(new MouseEvent("click")); // REPORT click label
  }
  render() {
    return (
      <label ref={this.label}>
        <input type="checkbox" checked={this.on} onchange={() => {}} /> Terms
      </label>
    );
  }
}

class DispatchesAnUnreadableEvent extends Component {
  @mounted
  start() {
    document.querySelector("input")?.dispatchEvent(new Event(kind)); // REPORT unreadable
  }
  render() {
    return <div />;
  }
}

class DispatchesAPrebuiltEvent extends Component {
  @mounted
  start() {
    document.getElementById("name")?.dispatchEvent(event); // REPORT unreadable prebuilt
  }
  render() {
    return <div />;
  }
}

class EditsTheFocusedField extends Component {
  @mounted
  start() {
    document.execCommand("insertText", false, "x"); // REPORT exec-command
  }
  render() {
    return <div />;
  }
}

class ChangesInAForEach extends Component {
  @state on = false;
  boxes = createRef<HTMLSelectElement>();
  @mounted
  start() {
    [1, 2].forEach(() => this.boxes.current!.dispatchEvent(new Event("change"))); // REPORT forEach
  }
  render() {
    return (
      <Select aria-label="s" ref={this.boxes} value="a" oninput={() => {}}>
        <option value="a">a</option>
      </Select>
    );
  }
}

class HandsItsOwnMethodToForEach extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    [1].forEach(this.tick);
  }
  tick = () => {
    this.box.current?.click(); // REPORT handed over
  };
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

class EditsFromEveryCommitHook extends Component<{ id: string }> {
  @state text = "";
  field = createRef<HTMLInputElement>();
  constructor() {
    super();
    this.field.current?.dispatchEvent(new Event("change")); // REPORT constructor
  }
  @created
  made() {
    this.field.current?.dispatchEvent(new Event("beforeinput")); // REPORT created
  }
  @destroyed
  gone() {
    this.field.current?.dispatchEvent(new CompositionEvent("compositionend")); // REPORT destroyed
  }
  @watchProp((props: { id: string }) => props.id)
  moved() {
    this.field.current?.dispatchEvent(new Event("compositionstart")); // REPORT watchProp
  }
  render() {
    this.field.current?.dispatchEvent(new Event("input")); // REPORT render
    return <input aria-label="t" ref={this.field} value={this.text} oninput={() => {}} />;
  }
}

class AwaitsInABranchFirst extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  async start() {
    if (this.on) await Promise.resolve();
    this.box.current?.click(); // REPORT await in a branch
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

class HandsACallbackToSomethingUnknown extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    later(() => this.box.current?.click()); // REPORT unknown caller
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

/** An element a ref's callback keeps in a field, clicked once the component mounts (bug list #20). */
class ClicksAKeptElement extends Component {
  @state on = false;
  el: HTMLInputElement | null = null;
  box = createRef<HTMLInputElement>((node) => {
    this.el = node;
  });
  @mounted
  start() {
    this.el!.click(); // REPORT a kept element
  }
  render() {
    return <input type="checkbox" aria-label="kept" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

/** A ref's element handed to a method that clicks it (bug list #20). */
class ClicksAHandedElement extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.press(this.box.current!);
  }
  press(el: HTMLInputElement) {
    el.click(); // REPORT a handed element
  }
  render() {
    return <input type="checkbox" aria-label="handed" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

/** A bound method held in a `const`, called at once (bug list #20). */
class CallsABoundConst extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    const go = this.go.bind(this);
    go();
  }
  go() {
    this.box.current?.click(); // REPORT a bound const
  }
  render() {
    return <input type="checkbox" aria-label="bound" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

/** A commit method a base declares, clicking a box the class extending it renders (bug list #20). */
class MountsInTheBase extends Component {
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.box.current?.click(); // REPORT an inherited mount
  }
}
class RendersForTheBase extends MountsInTheBase {
  @state on = false;
  render() {
    return <input type="checkbox" aria-label="inherited" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

/** A query's elements taken as an array before each is sent an edit (bug list #20). */
class DispatchesAtAQueryArray extends Component {
  root = createRef<HTMLDivElement>();
  @mounted
  start() {
    const root = this.root.current!;
    for (const each of Array.from(root.querySelectorAll("input"))) {
      each.dispatchEvent(new Event("input")); // REPORT Array.from of a query
    }
    for (const each of [...root.querySelectorAll("input")]) {
      each.dispatchEvent(new Event("input")); // REPORT a spread of a query
    }
    [...root.querySelectorAll("input")].map((each) => each.dispatchEvent(new Event("input"))); // REPORT map
    Array.from(root.querySelectorAll("input"))
      .filter((each) => each.name !== "")
      .forEach((each) => each.dispatchEvent(new Event("input"))); // REPORT filter, then forEach
  }
  render() {
    return <div ref={this.root} />;
  }
}

/** An edit in a field's initializer, which runs as the component is made (bug list #20). */
class EditsInAFieldInitializer extends Component {
  done = document.execCommand("insertText", false, "x"); // REPORT a field initializer
  render() {
    return <input aria-label="init" />;
  }
}

/** A `function` handed the component's `this` runs with it, as an arrow would (#11's `bindsThis`). */
class ClicksInAFunctionHandedThis extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    [1].forEach(function (this: ClicksInAFunctionHandedThis) {
      this.box.current?.click(); // REPORT a function handed this
    }, this);
  }
  render() {
    return <input type="checkbox" aria-label="handed" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

/* ---- Not reported ---- */

/** A `function` handed another object as its `this`: what it clicks is that object's. */
class ClicksInAFunctionHandedAnother extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  other = { box: createRef<HTMLInputElement>() };
  @mounted
  start() {
    [1].forEach(function (this: { box: { current: HTMLInputElement | null } }) {
      this.box.current?.click();
    }, this.other);
  }
  render() {
    return <input type="checkbox" aria-label="another" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

/** A kept element that is a button: a click on it edits no field (bug list #20). */
class ClicksAKeptButton extends Component {
  el: HTMLButtonElement | null = null;
  button = createRef<HTMLButtonElement>((node) => {
    this.el = node;
  });
  @mounted
  start() {
    this.el?.click();
  }
  render() {
    return <button type="button" ref={this.button} />;
  }
}

/** A button handed to a method that clicks it, and a box handed only from a handler (bug list #20). */
class HandsAButtonAndABoxLater extends Component {
  @state on = false;
  button = createRef<HTMLButtonElement>();
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.press(this.button.current!);
  }
  press(el: HTMLElement) {
    el.click();
  }
  toggle(el: HTMLInputElement) {
    el.click();
  }
  render() {
    return (
      <div>
        <button type="button" ref={this.button} />
        <input
          type="checkbox"
          aria-label="later"
          ref={this.box}
          checked={this.on}
          onchange={() => this.toggle(this.box.current!)}
        />
      </div>
    );
  }
}

/** A method taken unbound, or bound to something else: it does not reach the component (bug list #20). */
class HoldsAnUnboundMethod extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    const go = this.go;
    const other = this.go.bind({});
    try {
      go();
      other();
    } catch {}
  }
  go() {
    this.box.current?.click();
  }
  render() {
    return <input type="checkbox" aria-label="unbound" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

/** A base's `@mounted start` that the class extending it writes over: the base's never runs (bug list #20). */
class MountsInABaseWrittenOver extends Component {
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.box.current?.click();
  }
}
class WritesTheMountOver extends MountsInABaseWrittenOver {
  @state on = false;
  start() {}
  render() {
    return <input type="checkbox" aria-label="over" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

/** An array that is no query's, and an app's own `Array` (bug list #20). */
class DispatchesAtAnAppsArray extends Component {
  targets: EventTarget[] = [];
  @mounted
  start() {
    for (const each of Array.from(this.targets)) each.dispatchEvent(new Event("input"));
    [...this.targets].map((each) => each.dispatchEvent(new Event("input")));
    const Array = { from: (list: NodeListOf<HTMLInputElement>) => [] as EventTarget[] };
    for (const each of Array.from(document.querySelectorAll("input"))) each.dispatchEvent(new Event("input"));
  }
  render() {
    return <div />;
  }
}

/** A `static` field's initializer runs as the class is defined, in no commit (bug list #20). */
class EditsInAStaticField extends Component {
  static done = document.execCommand("insertText", false, "x");
  render() {
    return <input aria-label="static" />;
  }
}

class ClicksFromAHandler extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  rowClicked() {
    this.box.current?.click();
  }
  render() {
    return (
      <div onclick={this.rowClicked}>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={() => {}} />
      </div>
    );
  }
}

class ClicksAfterTheCommit extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    queueMicrotask(() => this.box.current?.click());
    setTimeout(() => this.box.current?.click(), 0);
    Promise.resolve().then(() => this.box.current?.click());
    queueMicrotask(this.tick);
  }
  tick = () => {
    this.box.current?.click();
  };
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

class ClicksPastAnAwait extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  async start() {
    await Promise.resolve();
    this.box.current?.click(); // REPORT click past an await
  }
  /** One meant for after the commit says so: handed to `queueMicrotask`. */
  @updated
  async later() {
    await Promise.resolve();
    queueMicrotask(() => this.box.current?.click());
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={() => {}} />;
  }
}

class ClicksAButtonAndAFileInput extends Component {
  button = createRef<HTMLButtonElement>();
  file = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.button.current?.click();
    this.file.current?.click();
  }
  render() {
    return (
      <div>
        <button type="button" ref={this.button}>
          Go
        </button>
        <input type="file" aria-label="f" ref={this.file} />
      </div>
    );
  }
}

class AnnouncesItself extends Component {
  @mounted
  start() {
    window.dispatchEvent(new CustomEvent(READY));
  }
  render() {
    return <div />;
  }
}

class WritesAnUncontrolledField extends Component {
  field = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.field.current!.value = "x";
  }
  render() {
    return <input aria-label="u" ref={this.field} />;
  }
}

class FocusesOnMount extends Component {
  field = createRef<HTMLInputElement>();
  @state text = "";
  @mounted
  start() {
    this.field.current?.focus();
  }
  render() {
    return <input aria-label="f" ref={this.field} value={this.text} oninput={() => {}} />;
  }
}

class DispatchesAtTheDocument extends Component {
  @mounted
  start() {
    document.dispatchEvent(new Event("change"));
    window.dispatchEvent(new Event("input"));
  }
  render() {
    return <div />;
  }
}

class Store extends EventTarget {}

class TellsAStore extends Component {
  store = new Store();
  @mounted
  start() {
    this.store.dispatchEvent(new Event("change"));
  }
  render() {
    return <div />;
  }
}

class HandlersWrittenInline extends Component {
  @state on = false;
  @state text = "";
  box = createRef<HTMLInputElement>();
  field = createRef<HTMLInputElement>();
  clear() {
    this.field.current!.value = "";
  }
  render() {
    return (
      <div onclick={() => this.box.current?.click()}>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={() => {}} />
        <input aria-label="t" ref={this.field} value={this.text} oninput={() => {}} />
        <button type="button" onclick={() => this.clear()}>
          Clear
        </button>
        {[1, 2].map((n) => (
          <button type="button" key={n} onclick={() => this.box.current?.click()}>
            {n}
          </button>
        ))}
      </div>
    );
  }
}

class ClicksALabelOfATextField extends Component {
  @state text = "";
  label = createRef<HTMLLabelElement>();
  named = createRef<HTMLLabelElement>();
  @mounted
  start() {
    this.label.current?.click();
    this.named.current?.click();
  }
  render() {
    return (
      <div>
        <label ref={this.label}>
          Name <input value={this.text} oninput={() => {}} />
        </label>
        <label ref={this.named} for="city">
          City
        </label>
        <input id="city" value={this.text} oninput={() => {}} />
      </div>
    );
  }
}

class ClicksALabelForABox extends Component {
  @state on = false;
  label = createRef<HTMLLabelElement>();
  @mounted
  start() {
    this.label.current?.click(); // REPORT label for a box
  }
  render() {
    return (
      <div>
        <label ref={this.label} for="terms">
          Terms
        </label>
        <input id="terms" type="checkbox" checked={this.on} onchange={() => {}} />
      </div>
    );
  }
}

class ARefCallbackRunsInTheCommit extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>((node) => node?.dispatchEvent(new Event("change"))); // REPORT ref callback
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flipped} />;
  }
  flipped() {}
}

declare function load(): Promise<string>;

class CallsALocalFunctionNow extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    const toggle = () => this.box.current?.click(); // REPORT local function called
    toggle();
    function tick(box: HTMLInputElement | null) {
      box?.dispatchEvent(new Event("change")); // REPORT a local function handed the box
    }
    tick(this.box.current);
    document.querySelector("input")?.dispatchEvent(new Event("input")); // REPORT query
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flipped} />;
  }
  flipped() {}
}

class AwaitsOnlyInABranch extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  async start() {
    const text = this.on ? await load() : "";
    void text;
    this.box.current?.click(); // REPORT branch await
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flipped} />;
  }
  flipped() {}
}

class DispatchesAHeldEdit extends Component {
  @state text = "";
  field = createRef<HTMLInputElement>();
  @mounted
  start() {
    const edit = new Event("input");
    this.field.current?.dispatchEvent(edit); // REPORT held edit
  }
  render() {
    return <input aria-label="t" ref={this.field} value={this.text} oninput={this.typed} />;
  }
  typed() {}
}

class HandlerHeldInALocal extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    const tick = () => this.box.current?.click();
    setTimeout(tick, 0);
  }
  render() {
    const toggle = () => this.box.current?.click();
    return (
      <div>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flipped} />
        <button type="button" onclick={toggle}>
          Toggle
        </button>
        <button type="button" onclick={this.on ? () => this.box.current?.click() : undefined}>
          Again
        </button>
      </div>
    );
  }
  flipped() {}
}

class AwaitsBeforeItClicks extends Component {
  @state on = false;
  @state text = "";
  box = createRef<HTMLInputElement>();
  @mounted
  async start() {
    this.text = await load();
    this.box.current?.click(); // REPORT click past an assigned await
  }
  @updated
  async again() {
    try {
      await load();
    } catch {
      return;
    }
    this.box.current?.click(); // REPORT click after a try that awaits
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flipped} />;
  }
  flipped() {}
}

class DispatchesAHeldFocus extends Component {
  @state text = "";
  field = createRef<HTMLInputElement>();
  @mounted
  start() {
    const focus = new FocusEvent("focus");
    this.field.current?.dispatchEvent(focus);
    new MutationObserver(() => this.field.current?.dispatchEvent(new Event("input")));
  }
  render() {
    return <input aria-label="t" ref={this.field} value={this.text} oninput={this.typed} />;
  }
  typed() {}
}

class ClicksInAnAccessor extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  get view() {
    this.box.current?.click(); // REPORT click in a getter render reads
    return null;
  }
  // Read by no one: `this.picked = true` only writes.
  get picked() {
    this.box.current?.click();
    return this.on;
  }
  set picked(next: boolean) {
    this.box.current?.click(); // REPORT click in a setter a commit hook writes
  }
  get count() {
    return 0;
  }
  set count(next: number) {
    this.box.current?.click(); // REPORT click in a setter a commit hook increments
  }
  set paired(next: boolean) {
    this.box.current?.click(); // REPORT click in a setter a destructuring writes
  }
  set looped(next: boolean) {
    this.box.current?.click(); // REPORT click in a setter a for…of writes
  }
  get unread() {
    this.box.current?.click();
    return null;
  }
  @mounted
  start() {
    this.picked = true;
    this.count++;
    [this.paired] = [true];
    for (this.looped of [true]) {
    }
  }
  render() {
    return (
      <div>
        {this.view}
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flipped} />
      </div>
    );
  }
  flipped() {}
}

class DispatchesThroughTheFormsElements extends Component {
  @state text = "";
  form = createRef<HTMLFormElement>();
  @mounted
  start() {
    const form = this.form.current!;
    form.elements.namedItem("email")?.dispatchEvent(new Event("input")); // REPORT through namedItem
    form.elements[0].dispatchEvent(new Event("change")); // REPORT through an index
    (form.elements as any).email.dispatchEvent(new Event("input")); // REPORT through a field's name
    form.elements.item(1)?.dispatchEvent(new Event("input")); // REPORT through item
  }
  render() {
    return (
      <form ref={this.form}>
        <input name="email" aria-label="e" value={this.text} oninput={this.typed} />
      </form>
    );
  }
  typed() {}
}

class ClicksThroughCallApplyBind extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.first.call(this);
    this.second.apply(this, []);
    this.third.bind(this)();
    queueMicrotask(this.later.bind(this));
  }
  first() {
    this.box.current?.click(); // REPORT click through call
  }
  second() {
    this.box.current?.click(); // REPORT click through apply
  }
  third() {
    this.box.current?.click(); // REPORT click through a bound call
  }
  later() {
    this.box.current?.click();
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flipped} />;
  }
  flipped() {}
}

class RendersAsAnArrow extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  render = () => {
    this.box.current?.click(); // REPORT click in a render written as an arrow
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flipped} />;
  };
  flipped() {}
}

/** A function expression kept in a field, made the callback of a ref kept in another. */
class ClicksThroughARefFunction extends Component {
  @state on = false;
  attach = function (node: HTMLInputElement | null) {
    node?.click(); // REPORT click in a ref's function-expression callback
  };
  box = createRef<HTMLInputElement>(this.attach);
  render() {
    return <input type="checkbox" aria-label="a" ref={this.box} checked={this.on} onchange={this.picked} />;
  }
  picked() {}
}

/** An event name read off its type: two that are no edit, and one that is. */
class DispatchesATypedName extends Component {
  @state text = "";
  field = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.notify("focus");
    this.edit("input");
  }
  notify(type: "focus" | "blur") {
    this.field.current?.dispatchEvent(new Event(type));
  }
  edit(type: "input" | "focus") {
    this.field.current?.dispatchEvent(new Event(type)); // REPORT an edit its type names
  }
  render() {
    return <input aria-label="t" ref={this.field} value={this.text} oninput={this.typed} />;
  }
  typed() {}
}

/** A method made a ref's callback through `.bind`, and a ref kept by the constructor. */
class ClicksThroughABoundRef extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>(this.attach.bind(this));
  other: { current: HTMLInputElement | null };
  local: { current: HTMLInputElement | null };
  constructor(props: unknown) {
    super(props);
    this.other = createRef<HTMLInputElement>((node) => node?.click()); // REPORT click in a ref callback the constructor makes
    const grab = (node: HTMLInputElement | null) => node?.click(); // REPORT click in a local function made a ref's callback
    this.local = createRef<HTMLInputElement>(grab);
  }
  attach(node: HTMLInputElement | null) {
    node?.click(); // REPORT click in a bound ref callback
  }
  render() {
    return (
      <div>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.picked} />
        <input type="checkbox" aria-label="o" ref={this.other} checked={this.on} onchange={this.picked} />
        <input type="checkbox" aria-label="l" ref={this.local} checked={this.on} onchange={this.picked} />
      </div>
    );
  }
  picked() {}
}

declare const either: "checkbox" | "text";

/** An input whose `type` may be a checkbox, and a label whose `for` names one in either branch. */
class ClicksWhatMayBeABox extends Component {
  @state on = false;
  @state text = "";
  box = createRef<HTMLInputElement>();
  label = createRef<HTMLLabelElement>();
  @mounted
  start() {
    this.box.current?.click(); // REPORT click on an input that may be a checkbox
    this.box.current!.value = "typed"; // REPORT write on an input that may be a text field
    this.label.current?.click(); // REPORT click on a label of what is a checkbox in one branch
  }
  render() {
    return (
      <div>
        <input type={either} aria-label="m" ref={this.box} value={this.text} oninput={this.typed} />
        {this.on ? (
          <input type="checkbox" id="x" aria-label="x" checked={this.on} onchange={this.typed} />
        ) : (
          <input id="x" aria-label="x" value={this.text} oninput={this.typed} />
        )}
        <label for="x" ref={this.label}>
          X
        </label>
      </div>
    );
  }
  typed() {}
}

declare const command: "bold" | "italic";

/** Commands that edit no field, by name or by type; and a query's callback in parentheses. */
class SettingsAndAWrappedQuery extends Component {
  @state text = "";
  graph = { elements: [] as EventTarget[] };
  label = createRef<HTMLLabelElement>();
  @mounted
  start() {
    document.execCommand("styleWithCSS", false, "true");
    document.execCommand(command);
    document.execCommand("delete"); // REPORT a command that edits
    document.execCommand("InsertText", false, "x"); // REPORT a command that edits, in another case
    this.label.current!.ownerDocument.execCommand("paste"); // REPORT through an element's document
    this.graph.elements[0].dispatchEvent(new Event("change"));
    document.querySelector("form")!.elements[0].dispatchEvent(new Event("input")); // REPORT a form found by a query
    document.querySelectorAll("input").forEach(((el) => el.dispatchEvent(new Event("input"))) as (el: Element) => void); // REPORT a query's callback in parentheses
    this.label.current?.click();
  }
  render() {
    return (
      <label ref={this.label}>
        Name
        <ErrorBoundary fallback={this.fallback}>
          <input aria-label="t" value={this.text} oninput={this.typed} />
        </ErrorBoundary>
      </label>
    );
  }
  fallback() {
    return null;
  }
  typed() {}
}

/** A project's own base, whose methods its subclasses call. */
class ClickingBase extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  tick() {
    this.box.current?.click(); // REPORT click in an inherited method
  }
  again() {
    this.box.current?.click(); // REPORT click in a method reached through super
  }
  // Overridden below, by one that clicks nothing: `this.quiet()` there is the subclass's own.
  quiet() {
    this.box.current?.click();
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.picked} />;
  }
  picked() {}
}

class ClicksThroughItsBase extends ClickingBase {
  @mounted
  start() {
    this.tick();
    this.quiet();
  }
  @updated
  moved() {
    super.again();
  }
  again() {}
  quiet() {}
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.picked} />;
  }
}

/** A ref callback method a base declares, and a ref its render attaches, used by a subclass. */
class RefsInABase extends Component {
  @state on = false;
  @state text = "";
  box = createRef<HTMLInputElement>();
  label = createRef<HTMLLabelElement>();
  attach(node: HTMLInputElement | null) {
    node?.click(); // REPORT click in an inherited ref method
  }
  render() {
    return (
      <div>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />
        <input id="inherited-text" aria-label="t" value={this.text} oninput={this.flip} />
        <label for="inherited-text" ref={this.label}>
          T
        </label>
      </div>
    );
  }
  flip() {}
}

class UsesRefsInABase extends RefsInABase {
  @mounted
  start() {
    this.box.current?.click(); // REPORT click on a ref the inherited render attaches
    // A label of a text field, in the inherited render: a click there only moves the focus.
    this.label.current?.click();
  }
}

class UsesARefMethodInABase extends RefsInABase {
  third = createRef<HTMLInputElement>(this.attach);
  render() {
    return <input type="checkbox" aria-label="c" ref={this.third} checked={this.on} onchange={this.flip} />;
  }
}

/** Three classes deep: `super.start()` in the middle one reaches the first. */
class FirstOfThree extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  start() {
    this.box.current?.click(); // REPORT click reached through a middle class's super
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  flip() {}
}

class SecondOfThree extends FirstOfThree {
  start() {
    super.start();
  }
}

class ThirdOfThree extends SecondOfThree {
  @mounted
  go() {
    this.start();
  }
}

/** A handler taken away when the component goes: never run there. */
class RemovesItsListener extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  @mounted
  start() {
    document.addEventListener("keydown", this.onKey);
  }
  @destroyed
  stop() {
    document.removeEventListener("keydown", this.onKey);
  }
  onKey = () => {
    this.box.current?.click();
  };
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  flip() {}
}

/** A base whose render calls a method a subclass gives a body. */
class RendersWithAHook extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  render() {
    this.setup();
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  setup() {}
  flip() {}
}

class FillsTheHook extends RendersWithAHook {
  setup() {
    this.box.current?.click(); // REPORT click in a method an inherited render calls
  }
}

/** A field that is not a function hides the base method of its name; a `function`'s `this` is not the class. */
class ShadowsAndOtherThis extends ClickingBase {
  @state count = 0;
  num = createRef<HTMLInputElement>();
  // Hides the base's clicking `tick`.
  @mounted
  tick = this.nothing.bind(this);
  @updated
  moved() {
    [1].forEach(
      function (this: { box: { current: HTMLInputElement | null }; press(): void }) {
        this.box.current?.click();
        this.press();
      },
      { box: createRef<HTMLInputElement>(), press() {} },
    );
    this.num.current!.value++; // REPORT write by ++
    this.box.current!["checked"] = true; // REPORT write by an index
  }
  nothing() {}
  // Called by no one here: the `press` above is the object's.
  press() {
    this.box.current?.click();
  }
  render() {
    return (
      <div>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.picked} />
        <input type="number" aria-label="n" ref={this.num} value={this.count} oninput={this.picked} />
      </div>
    );
  }
}

/** A `function` kept in a field is the class's own method: its `this` is the component. */
class FieldFunctionThis extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  go = function (this: FieldFunctionThis) {
    this.box.current?.click(); // REPORT click in a field's function, called as the class's method
  };
  @mounted
  start() {
    this.go();
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  flip() {}
}

declare const anEventName: () => keyof HTMLElementEventMap;

/** An event named by a DOM map's keys: with the real DOM lib, `input` among them. */
class DispatchesAMapsKey extends Component {
  @state text = "";
  field = createRef<HTMLInputElement>();
  @mounted
  start() {
    this.field.current?.dispatchEvent(new Event(anEventName())); // REPORT a type read off a stand-in
  }
  render() {
    return <input aria-label="t" ref={this.field} value={this.text} oninput={this.typed} />;
  }
  typed() {}
}

/** A getter a base declares, which a subclass's field hides. */
class GetterInABase extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  get view(): unknown {
    this.box.current?.click();
    return 1;
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  flip() {}
}

class HidesTheGetter extends GetterInABase {
  // A field: reading `this.view` reads it, and the getter never runs.
  view = 2;
  @mounted
  start() {
    console.log(this.view);
  }
}

/** `#private` names are their own class's: the subclass's `#prime` is not the one its base calls. */
class PrivateBase extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>();
  #own = createRef<HTMLInputElement>();
  render() {
    this.#prime();
    return (
      <div>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />
        <input type="checkbox" aria-label="o" ref={this.#own} checked={this.on} onchange={this.flip} />
      </div>
    );
  }
  #prime() {}
  flip() {}
}

class PrivateSub extends PrivateBase {
  #own = createRef<HTMLInputElement>();
  // Called by no one: the base's render calls the base's `#prime`.
  #prime() {
    this.box.current?.click();
  }
  @mounted
  start() {
    // This class's `#own`, which no element holds: the base's `#own` is another field.
    this.#own.current?.click();
  }
}

/** One callback two refs are made with: handed the elements of both. */
class OneCallbackTwoRefs extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>(this.attached);
  wrap = createRef<HTMLDivElement>(this.attached);
  attached(node: HTMLElement | null) {
    node?.click(); // REPORT click in a callback two refs share
  }
  render() {
    return (
      <div ref={this.wrap}>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />
      </div>
    );
  }
  flip() {}
}

/** A `document` of the app's own, and core's `createRef` under another name. */
class LocalDocumentAndARenamedRef extends Component {
  @state on = false;
  box: { current: HTMLInputElement | null };
  constructor(props: unknown) {
    super(props);
    this.box = makeRef<HTMLInputElement>((node) => node?.click()); // REPORT click in a renamed createRef's callback
  }
  @mounted
  start() {
    const document = { execCommand(_command: string) {} };
    document.execCommand("insertText");
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  flip() {}
}

/** A base with an instance method that does nothing. */
class CalmBase extends Component {
  calm() {}
}

/** A model's own `document`, the window's, and a static method of the inherited instance method's name. */
class DocumentsAndStatics extends CalmBase {
  @state text = "";
  model = { document: { execCommand(_command: string) {} } };
  @mounted
  start() {
    this.model.document.execCommand("insertText");
    window.document.execCommand("insertText"); // REPORT the window's document
    this.calm();
  }
  // The class's own, not an instance's: `this.calm()` above calls the base's.
  static calm() {
    document.querySelector("input")!.dispatchEvent(new Event("input"));
  }
  render() {
    return <input aria-label="t" value={this.text} oninput={this.typed} />;
  }
  typed() {}
}

/** A class written inside a component makes refs of its own; a `for` written as nothing is none. */
class NestedRefAndAnEmptyFor extends Component {
  @state on = false;
  @state typed = "";
  box = createRef<HTMLInputElement>();
  label = createRef<HTMLLabelElement>();
  text = createRef<HTMLInputElement>();
  other = createRef<HTMLLabelElement>();
  @mounted
  start() {
    const Helper = class {
      box = createRef<HTMLInputElement>((el) => el?.click());
      text = createRef<HTMLInputElement>();
      render() {
        return (
          <div>
            <input type="checkbox" aria-label="h" ref={this.text} />
            <input type="checkbox" aria-label="s" id="shared-id" />
          </div>
        );
      }
    };
    new Helper();
    this.label.current?.click();
    // The component's `text` is on a text field: the helper's checkbox is another object's ref.
    this.text.current?.click();
    // Its `for` names the component's text field; the helper's box of that id is another render's.
    this.other.current?.click();
  }
  render() {
    return (
      <div>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />
        <label ref={this.label} for={undefined}>
          Name <input type="text" aria-label="n" ref={this.text} value={this.typed} oninput={this.flip} />
        </label>
        <input type="text" aria-label="shared" id="shared-id" value={this.typed} oninput={this.flip} />
        <label for="shared-id" ref={this.other}>
          Shared
        </label>
      </div>
    );
  }
  flip() {}
}

/** A `click` built as a plain event, a ref a subclass makes again, and another instance's `#private`. */
class CallbackBase extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>(this.attached);
  attached(node: HTMLInputElement | null) {
    node?.click();
  }
}

class PlainClicksAndPeers extends CallbackBase {
  // Made again without a callback: the base's `attached` is never handed an element.
  box = createRef<HTMLInputElement>();
  peers: PlainClicksAndPeers[] = [];
  @mounted
  start() {
    // Neither toggles a box: only a mouse event's `click` activates.
    this.box.current?.dispatchEvent(new Event("click"));
    this.box.current?.dispatchEvent(new CustomEvent("click"));
    // Another instance's `#prime`, clicking that instance's box.
    for (const peer of this.peers) peer.#prime();
  }
  #prime() {
    this.box.current?.click();
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  flip() {}
}

/** A base whose ref is made with a callback; a subclass only narrows its type with `declare`. */
class CallbackKeptBase extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>(this.attached);
  attached(node: HTMLInputElement | null) {
    node?.click(); // REPORT click in a base's ref callback a `declare` does not replace
  }
}

class DeclaresItsBox extends CallbackKeptBase {
  declare box: { current: HTMLInputElement | null };
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  flip() {}
}

declare function once<T>(fn: T): T;

/** No box among the types an input can be; a plain event at a label; a handler wrapped in a call. */
class NoBoxAmongTheTypes extends Component {
  @state on = false;
  @state locked = false;
  @state text = "";
  box = createRef<HTMLInputElement>();
  label = createRef<HTMLLabelElement>();
  boxLabel = createRef<HTMLLabelElement>();
  field = createRef<HTMLInputElement>();
  @mounted
  start() {
    // A label of a field that is hidden or text: a click there only moves the focus.
    this.label.current?.click();
    this.field.current?.click();
    // A plain event at a label: only a mouse event's click is passed on, whatever its type is.
    this.boxLabel.current?.dispatchEvent(new Event(kind));
    // Two arms naming one event: one edit, one report.
    const type = this.locked ? "input" : "input";
    this.field.current?.dispatchEvent(new Event(type)); // REPORT one dispatch for two arms naming it
  }
  render() {
    return (
      <div>
        <label ref={this.label}>
          Name{" "}
          <input
            type={this.locked ? "hidden" : "text"}
            aria-label="n"
            ref={this.field}
            value={this.text}
            oninput={this.flip}
          />
        </label>
        <label ref={this.boxLabel}>
          <input type="checkbox" aria-label="c" checked={this.on} onchange={this.flip} />
        </label>
        <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />
        <button type="button" onclick={once(() => this.box.current?.click())}>
          Once
        </button>
      </div>
    );
  }
  flip() {}
}

/** A ref its constructor makes again, without the callback the field made it with. */
class RefRemadeBase extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>(this.attached);
  attached(node: HTMLInputElement | null) {
    node?.click(); // REPORT the base's own ref has its callback
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  flip() {}
}

// Its constructor makes `box` again with no callback: `attached` is never handed an element here.
class RemadeByTheConstructor extends RefRemadeBase {
  constructor(props: unknown) {
    super(props);
    this.box = createRef<HTMLInputElement>();
  }
}

/** Its own field made with a callback, made again by its constructor without one. */
class RemadeInItsOwnConstructor extends Component {
  @state on = false;
  box = createRef<HTMLInputElement>(this.attached);
  constructor(props: unknown) {
    super(props);
    this.box = createRef<HTMLInputElement>();
  }
  attached(node: HTMLInputElement | null) {
    node?.click();
  }
  render() {
    return <input type="checkbox" aria-label="b" ref={this.box} checked={this.on} onchange={this.flip} />;
  }
  flip() {}
}

/** An app's own graph, with a `closest` that finds no element. */
declare class Graph {
  closest(point: number): EventTarget;
}

/** A disabled box, one callback two refs share, and a store's `closest`. */
class DisabledSharedAndAGraph extends Component {
  @state on = false;
  @state text = "";
  box = createRef<HTMLInputElement>();
  a = createRef<HTMLDivElement>(this.attached);
  b = createRef<HTMLInputElement>(this.attached);
  graph = new Graph();
  @mounted
  start() {
    // `click()` on a control written `disabled` does nothing.
    this.box.current?.click();
    this.graph.closest(1).dispatchEvent(new Event("change"));
  }
  attached(node: HTMLElement | null) {
    node?.dispatchEvent(new Event("input")); // REPORT the field reached through the second ref
  }
  render() {
    return (
      <div ref={this.a}>
        <input type="checkbox" aria-label="d" ref={this.box} checked={this.on} onchange={this.flip} disabled />
        <input aria-label="t" ref={this.b} value={this.text} oninput={this.flip} />
      </div>
    );
  }
  flip() {}
}

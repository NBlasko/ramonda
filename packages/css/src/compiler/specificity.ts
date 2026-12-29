/**
 * A selector's specificity, which the stylesheet has to say in LAYERS.
 *
 * A browser asks which layer a rule is in before it asks how specific the rule is. So a sheet built
 * on layers and silent about selectors takes specificity away: measured in Chromium, Firefox and
 * WebKit, `padding-left: 4px; &:hover { padding: 8px; }` kept 4px on hover, where the same lines
 * written by hand give 8px. `layerPathFor` puts a selector's weight in the path, and this is what
 * counts it.
 */

/** How heavy a selector is, the way CSS counts it. */
export interface Weight {
  readonly ids: number;
  readonly classes: number;
  readonly types: number;
}

const compare = (a: Weight, b: Weight): number => a.ids - b.ids || a.classes - b.classes || a.types - b.types;

/** The functions that weigh as much as their heaviest argument, and what each adds of its own. */
const HEAVIEST: Readonly<Record<string, { readonly classes: number; readonly types: number }>> = {
  ":is": { classes: 0, types: 0 },
  ":not": { classes: 0, types: 0 },
  ":has": { classes: 0, types: 0 },
  ":matches": { classes: 0, types: 0 },
  ":-webkit-any": { classes: 0, types: 0 },
  ":-moz-any": { classes: 0, types: 0 },
  ":host": { classes: 1, types: 0 },
  ":host-context": { classes: 1, types: 0 },
  "::slotted": { classes: 0, types: 1 },
};

/** The four pseudo-elements CSS still reads with one colon. */
const ONE_COLON = new Set([":before", ":after", ":first-line", ":first-letter"]);

/** A character a name is made of: a letter, a digit, `-`, `_`, or anything past ASCII. */
function inName(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 95 ||
    code > 127
  );
}

/** One arm of a list: its text, and its weight. */
interface Arm {
  readonly from: number;
  readonly to: number;
  readonly weight: Weight;
}

/**
 * A selector list, read once from left to right — an argument is read where it stands, so a selector
 * nested thousands deep costs what its length costs.
 */
class Reader {
  at = 0;
  constructor(readonly text: string) {}

  /** The arms up to the `)` that closes this list, or to the end. */
  list(): Arm[] {
    const arms: Arm[] = [];
    let from = this.at;
    let ids = 0;
    let classes = 0;
    let types = 0;
    const close = () => arms.push({ from, to: this.at, weight: { ids, classes, types } });

    while (this.at < this.text.length) {
      const char = this.text[this.at];
      if (char === ")") break;
      if (char === ",") {
        close();
        ids = classes = types = 0;
        from = ++this.at;
      } else if (char === '"' || char === "'") {
        this.string();
      } else if (char === "&") {
        this.at++;
        classes++;
      } else if (char === "#") {
        this.at++;
        this.name();
        ids++;
      } else if (char === ".") {
        this.at++;
        this.name();
        classes++;
      } else if (char === "[") {
        this.attribute();
        classes++;
      } else if (char === ":") {
        const own = this.pseudo();
        ids += own.ids;
        classes += own.classes;
        types += own.types;
      } else if (char === "\\" || inName(char.charCodeAt(0))) {
        this.name();
        // `svg|a` names a namespace first, which weighs nothing.
        if (this.text[this.at] === "|" && this.text[this.at + 1] !== "|") this.at++;
        else types++;
      } else {
        this.at++;
      }
    }
    close();
    return arms;
  }

  private pseudo(): Weight {
    const start = this.at;
    while (this.text[this.at] === ":") this.at++;
    this.name();
    const name = this.text.slice(start, this.at).toLowerCase();
    const element = name.startsWith("::") || ONE_COLON.has(name);
    const own = { ids: 0, classes: element ? 0 : 1, types: element ? 1 : 0 };
    if (this.text[this.at] !== "(") return own;
    this.at++;

    if (name === ":where") {
      this.argument();
      return { ids: 0, classes: 0, types: 0 };
    }
    const heaviest = HEAVIEST[name];
    // `:nth-child(2n of .a)` weighs as the pseudo-class AND the heaviest selector after `of`.
    const counted = name === ":nth-child" || name === ":nth-last-child";
    if (heaviest === undefined && !(counted && this.untilOf())) {
      this.argument();
      return own;
    }
    const adds = heaviest ?? own;
    const most = this.list().reduce((a, b) => (compare(a.weight, b.weight) >= 0 ? a : b)).weight;
    this.at++;
    return { ids: most.ids, classes: most.classes + adds.classes, types: most.types + adds.types };
  }

  /** Steps past the `of` in an `An+B of S`, or stays put and says there is none. */
  private untilOf(): boolean {
    for (let at = this.at; at < this.text.length; at++) {
      const char = this.text[at];
      if (char === ")" || char === "(") return false;
      if (/\s/.test(char) && /^of\s/i.test(this.text.slice(at + 1, at + 4))) {
        this.at = at + 3;
        return true;
      }
    }
    return false;
  }

  /** Past the `)` that closes the argument this stands in. */
  private argument(): void {
    let depth = 1;
    while (this.at < this.text.length) {
      const char = this.text[this.at];
      if (char === '"' || char === "'") {
        this.string();
        continue;
      }
      this.at += char === "\\" ? 2 : 1;
      if (char === "(") depth++;
      else if (char === ")" && --depth === 0) return;
    }
  }

  private attribute(): void {
    while (this.at < this.text.length) {
      const char = this.text[this.at];
      if (char === '"' || char === "'") {
        this.string();
        continue;
      }
      this.at += char === "\\" ? 2 : 1;
      if (char === "]") return;
    }
  }

  private string(): void {
    const quote = this.text[this.at++];
    while (this.at < this.text.length) {
      const char = this.text[this.at];
      this.at += char === "\\" ? 2 : 1;
      if (char === quote) return;
    }
  }

  private name(): void {
    while (this.at < this.text.length) {
      if (this.text[this.at] === "\\") {
        const code = /[0-9a-f]/i.test(this.text[this.at + 1] ?? "");
        this.at += 2;
        if (!code) continue;
        // `\31 0` is one name: the space ends the escape and belongs to it.
        while (/[0-9a-f]/i.test(this.text[this.at] ?? "")) this.at++;
        if (this.text[this.at] === " ") this.at++;
      } else if (inName(this.text.charCodeAt(this.at))) this.at++;
      else return;
    }
  }
}

/** What each arm of a list adds to the class the block is, and the arm's own text. */
export function armsOf(selector: string): { readonly text: string; readonly weight: Weight }[] {
  return new Reader(selector).list().map(({ from, to, weight }) => ({
    text: selector.slice(from, to).trim(),
    // `&` is the class itself, which every rule of the element carries: only what is added counts.
    weight: { ...weight, classes: weight.classes - 1 },
  }));
}

/** What a selector adds to the class it is written on — of a list, its heaviest arm. */
export function addedWeight(selector: string): Weight {
  return armsOf(selector).reduce((a, b) => (compare(a.weight, b.weight) >= 0 ? a : b)).weight;
}

/**
 * A list as one selector per weight, in the order each weight first appears.
 *
 * A browser weighs a rule by the arm that matched, and a rule can stand in only one layer — so
 * `&:hover, &:focus-within .title` is written as two rules, each in its own. Arms of one weight stay
 * together, which is nearly every list there is.
 */
export function byWeight(selector: string): { readonly selector: string; readonly weight: Weight }[] {
  if (!selector.includes(",")) return [{ selector, weight: addedWeight(selector) }];
  const groups: { texts: string[]; weight: Weight }[] = [];
  for (const { text, weight } of armsOf(selector)) {
    const group = groups.find((one) => compare(one.weight, weight) === 0);
    if (group === undefined) groups.push({ texts: [text], weight });
    else group.texts.push(text);
  }
  if (groups.length === 1) return [{ selector, weight: groups[0].weight }];
  return groups.map((one) => ({ selector: one.texts.join(", "), weight: one.weight }));
}

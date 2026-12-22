import { diagnose } from "./diagnostics";
import { displayName } from "../helpers/utils";
import type { MaybeComponent } from "../types/vdom";

/**
 * Development only: a node a render placed is no longer where it put it, and the render did not take it out.
 *
 * Unreachable from inside a pure Ramonda app: the diff takes out every node it placed itself, and its record
 * says so. It is a BOUNDARY problem, as RMD016 is — a library handed an element with children of its own
 * writes `innerHTML`, code writes `textContent`, a `@destroyed` or a ref's callback takes a node out. The
 * render goes on as if the node were there, and what the element shows stops following it.
 *
 * Asked where a pass reads what it placed last time, before it claims anything — the record of an element's
 * own children, a region's entries, a compiled block's sites — so it reads nothing the pass did not already
 * have. Reported once per component, element and node name: the source, not the occurrence.
 */
export function reportTakenOut(parent: Node, node: Node, owner: MaybeComponent): void {
  const where = owner === undefined ? "the root" : `<${displayName(owner)} />`;
  const element = `<${parent.nodeName.toLowerCase()}>`;
  const lost = node.nodeType === 3 ? "a text node" : `<${node.nodeName.toLowerCase()}>`;
  diagnose(
    "RMD068",
    `${where}:${element}:${lost}`,
    `${lost} the render placed in ${element}, in ${where}, is no longer there, and the render did not take it out.`,
  );
}

/**
 * Whether `node`, placed in `parent`, is gone with something lost: an element, or a text node with no text
 * in its place. A text node REPLACED by text — `textContent` written, a form's reset of an `<output>`,
 * `document.title` set — is claimed by the next pass and written into: nothing is lost, and nothing is said.
 */
export function takenOut(parent: Node, node: Node): boolean {
  if (node.parentNode === parent) return false;
  if (node.nodeType !== 3) return true;
  for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
    if (child.nodeType === 3) return false;
  }
  return true;
}

/** Reports the first of `placed` that other code took out of `parent` — see `takenOut`. */
export function checkStillPlaced(parent: Node, placed: ChildNode | readonly ChildNode[], owner: MaybeComponent): void {
  for (const node of Array.isArray(placed) ? (placed as readonly ChildNode[]) : [placed as ChildNode]) {
    if (!takenOut(parent, node)) continue;
    reportTakenOut(parent, node, owner);
    return;
  }
}

import { enclosingBlock } from "./enclosingBlock";
import { settleProps } from "../helpers/common";
import {
  applyChangesOnAttributes,
  dropCallbacks,
  holdCallbacks,
  letGoOfRef,
  runCallbacks,
  startLettingGo,
  stopLettingGo,
  appFailed,
  appMountedIn,
  renderingFor,
} from "./Attribute";
import { applyBlock, blockOf, blockStateOf, markupOf, type BlockVNode } from "./block";
import { checkStillPlaced } from "../debug/takenOut";
import type {
  BaseComponent,
  ComponentChild,
  EnhancedHTMLNode,
  EnhancedNode,
  MaybeEnhancedNode,
  ComponentClassKind,
  VNode,
  VNodeComponent,
  EnhancedChildNode,
  MaybeComponent,
  VNodeString,
  EnhancedSVGElement,
  ListRegion,
  ComponentRegion,
  RecordEntry,
} from "../types/vdom";
import { addTaskToQueue } from "./Task";
import { errorHandler } from "./errorHandler";
import { arePropsBagsEqual } from "../helpers/arePropsBagsEqual";
import {
  DONE,
  TEXT_TYPE,
  svgNamespaceUri,
  IS_SVG,
  KEY_SYM,
  SLOT_SYM,
  WRITTEN_FROM,
  BLOCK_CLOSE,
  BLOCK_OWNER,
  HOSTS_A_BLOCK,
  HAS_REGION,
  COMPONENT_TYPE,
  CHILD_RECORD,
  ORIGIN_SYM,
  REF_SYM,
  STABLE_PROPS,
} from "../helpers/constants";
import { generateRenderOutput } from "../helpers/generateRenderOutput";
import { isListNode, isVNode } from "../vdom/guards";
import { queuePostCommit, flushAfterCommit, currentCommit } from "./commit";
import { lifecycleCleanupManagement } from "../helpers/lifecycleMenagement";
import { checkNesting } from "../debug/domNesting";
import { seedWatchProps } from "../helpers/watchProps";
import type { Context } from "../types/commonTypes";
import { COMPONENT_RUNTIME, GLOBAL_RUNTIME, finishConstruction } from "./runtime";
import { queueComponentEffects } from "../reactivity/effect";
import { getRenderEnv, rendersOnServer } from "./renderEnv";
import { getServerWorkCollector } from "./serverWork";
import {
  ListEngine,
  isLazyList,
  buildLazyList,
  enclosingRow,
  enclosingHost,
  atTopLevel,
  isAtTopLevel,
  type LazyListNode,
  type ListHost,
  type RowScope,
} from "../helpers/listEngine";
import { snapshotOwnProps, lintUnpersistedState } from "../hydration/lint";
import { constructingOnServer } from "../hydration/initialState";
import { lintChildKeys } from "../debug/lintChildren";
import { timerOwner } from "../debug/timerGuard";
import type { Runtime } from "./runtime";
import { inputRemoved } from "./field";

/**
 * Brings one ELEMENT into line with its vnode. Components do not come through here.
 *
 * A component owns a range rather than a node, so it is reconciled where ranges live —
 * `reconcileEntries`, beside a list — and it never has a node for this to be handed. What is left
 * here is exactly what it always did for markup: attributes, then children.
 */
export function diffAndMerge(
  vnode: VNode,
  placeholderComponent: MaybeComponent,
  maybeenhancedNode: MaybeEnhancedNode | EnhancedChildNode,
): EnhancedNode | EnhancedChildNode {
  if (vnode.type === TEXT_TYPE) {
    return executeChangesOnStringNode(vnode, placeholderComponent, maybeenhancedNode);
  }

  /**
   * A component reached the node path, which means a children array lost its `HAS_REGION` mark.
   *
   * Loud rather than silent: without the mark the parent keeps no record, so the component would be
   * built with nowhere to say which nodes are its own — and the failure would surface much later, as
   * a sibling adopting its nodes. Every producer of a children array stamps the flag
   * (`normalizeChildren`, `generateRenderOutput`), so reaching this is a framework bug.
   */
  throw new Error(
    // `||` for uniformity, not pinned: reaching this line at all is a framework bug, so there is no
    // shape to write a test around. See `helpers/utils.ts`.
    `[Ramonda] <${(vnode.name as { name?: string })?.name || "component"}> reached the element diff. ` +
      "A component is a region and is reconciled by reconcileEntries; the children array it arrived " +
      "in was not marked as holding one.",
  );
}

/**
 * Mounts a root into a container, and leaves the record that describes it.
 *
 * The ordinary level reconcile, given one child and an empty history — so a root may be a component,
 * an element, a list or a string, exactly as any child may. A component is a range, so what a root
 * leaves behind is a record rather than the one node it used to be.
 *
 * `bootstrap`, `renderToString` and the test harness all enter here.
 */
export function mountRoot(vnode: ComponentChild, container: ChildNode): void {
  appMountedIn(container);
  // One teardown, as a drain's — see `rerenderRoot`.
  startLettingGo();
  try {
    mountRootIn(vnode, container);
  } catch (error) {
    stopLettingGo(true);
    // The build failed: no app lives here, and what it left holds no ref past it. A `@mounted` that throws
    // after it leaves the app living — see `appMountedIn`.
    appFailed(container);
    throw error;
  }
  stopLettingGo();
}

function mountRootIn(vnode: ComponentChild, container: ChildNode): void {
  const unclaimed: (EnhancedChildNode | DONE)[] = [];
  const result = atTopLevel(() => reconcileEntries([vnode], NO_ENTRIES, undefined, undefined, container, unclaimed));
  (container as EnhancedChildNode)[CHILD_RECORD] = result.entries;

  /**
   * Inserted before whatever the BUILD itself put in the container, not appended past it.
   *
   * "A root mount has an empty container" was the assumption, and it is wrong by the time this line
   * runs: `reconcileEntries` above has already executed every `@created` in the tree, and a `Portal`
   * aimed at this same container — `document.body`, or the app root — appends its anchors there
   * during that call. Measured on `bootstrap(<App/>, host)` with a portal aimed at `host`: the page
   * came out `|<pin>|<own><tail>`, the portal's block permanently in front of the app's own markup,
   * and no later render healed it.
   *
   * There is still no teardown to race with, which is what the old note was really about — nothing
   * has been unmounted here. Only the "empty" half was untrue.
   */
  const ordered: ChildNode[] = [];
  flattenEntries(result.entries, ordered);
  const guest = firstHostedBlock(container);
  for (const child of ordered) container.insertBefore(child, guest);
}

/**
 * The component whose block a node sits in — the innermost one, when they nest.
 *
 * The reverse of the record, and it has to be computed rather than read: a node no longer carries a
 * back-reference to a component, because a component is not a node. Nothing in the render path needs
 * this — the diff walks the record forwards — so it is deliberately a search rather than a map
 * maintained on every mount. Its callers are the devtools inspector and the test harness, both of
 * which start from "the user clicked this node".
 *
 * The search stops at the FIRST record that answers, and that is what makes the answer the deepest
 * one. Records are met innermost-first while climbing, and the component that owns a node has its
 * region in the record of that node's own DOM parent — so the first hit is already the innermost
 * component. Carrying on would find every ancestor component too and overwrite the real answer with
 * the root: measured, `componentAt(span)` said `Two` where `Counter` owns the span.
 */
export function componentAt(node: Node): BaseComponent | undefined {
  let found: BaseComponent | undefined;

  const search = (entries: RecordEntry[]): void => {
    for (const entry of entries) {
      if (!isRegion(entry)) continue;

      const nodes: ChildNode[] = [];
      flattenEntries([entry], nodes);
      if (!nodes.some((one) => one === node || one.contains(node))) continue;

      if (isComponentRegion(entry)) found = entry.instance;
      search(entry.entries);
    }
  };

  for (let at: Node | null = node; at !== null; at = at.parentNode) {
    const record = (at as EnhancedChildNode)[CHILD_RECORD];
    if (record === undefined) continue;
    search(record);
    if (found !== undefined) return found;
  }

  /**
   * The MOUNT CONTAINER, which no component's range covers — it is the thing the root was rendered
   * into, not part of what anything rendered. Asking about it means asking for the root, which is
   * what a test harness and a devtools panel both want, so the record it holds is read directly
   * rather than answering `undefined` for the one node a caller is most likely to start from.
   */
  if (found === undefined) {
    for (const entry of (node as EnhancedChildNode)[CHILD_RECORD] ?? []) {
      if (isRegion(entry) && isComponentRegion(entry)) return entry.instance;
    }
  }

  return found;
}

/**
 * Every component under a node, outermost first, in document order.
 *
 * The record read as a tree, which is the only way to see a component that owns NO nodes: a render
 * that returned `null` is a live component with state and a lifecycle, and `componentAt` can never
 * answer for it because there is no node to ask about. Nothing in the render path needs this either —
 * it is for the devtools tree and for a harness that wants to name a component rather than point at
 * a node.
 */
export function componentsIn(node: Node): BaseComponent[] {
  const found: BaseComponent[] = [];

  const walk = (entries: RecordEntry[]): void => {
    for (const entry of entries) {
      if (!isRegion(entry)) {
        // A plain element, which may hold components deeper down. It keeps a record only when a
        // component is among its OWN children — an element in between keeps none, so descending has
        // to go through the DOM until the next record turns up. Reading only the record here missed
        // every component under an intermediate element: measured on `<div><section><Child/>`.
        found.push(...componentsIn(entry));
        continue;
      }
      if (isComponentRegion(entry)) found.push(entry.instance);
      walk(entry.entries);
    }
  };

  const record = (node as EnhancedChildNode)[CHILD_RECORD];
  if (record === undefined) {
    // No record of its own: the walk goes through the DOM, and a comment child is descended into
    // like any other — the block published on it is read by the branch below, one level down.
    for (const child of Array.from(node.childNodes)) found.push(...componentsIn(child));
    return found;
  }

  walk(record);

  /**
   * A `ChildrenRegion`'s block, published on its opening anchor.
   *
   * Its record is the region's own, so this node's record does not describe it — a portal writes
   * into a target it SHARES, and a walk that read only the parent's record lost the portalled
   * component entirely, where the old DOM walk found it through the back-reference on a node.
   *
   * Only on this branch. Where the node has no record the loop above already descends into the
   * comment, and doing both visited every block twice: the harness reported one portalled component
   * as two, and the devtools tree drew it twice.
   */
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType !== 8) continue;
    const block = (child as EnhancedChildNode)[CHILD_RECORD];
    if (block !== undefined) walk(block);
  }

  return found;
}

/**
 * Reconciles a root that is already mounted, against the record its container holds.
 *
 * What `rerenderRoot` needs, and it cannot be the ordinary element path: the container is not
 * something a render produced, so there is no vnode for it — only the one entry inside it.
 */
export function rerenderRoot(vnode: ComponentChild, container: ChildNode): void {
  // One teardown, as a drain's: a shared ref this pass lets go of is handed over once it is over.
  startLettingGo();
  try {
    rerenderRootIn(vnode, container);
  } catch (error) {
    stopLettingGo(true);
    throw error;
  }
  stopLettingGo();
}

function rerenderRootIn(vnode: ComponentChild, container: ChildNode): void {
  const node = container as EnhancedChildNode;
  const previous = node[CHILD_RECORD] ?? [];
  const unclaimed: (EnhancedChildNode | DONE)[] = [];
  const result = atTopLevel(() => reconcileEntries([vnode], previous, undefined, undefined, container, unclaimed));
  node[CHILD_RECORD] = result.entries;

  unmountChildrenNodes(unclaimed, false);

  if (result.changed || unclaimed.length > 0) {
    const ordered: ChildNode[] = [];
    flattenEntries(result.entries, ordered);
    reorderChildren(container, ordered);
  }
}

/**
 * Brings a component's own block into line, for a render nobody else asked for.
 *
 * A component re-rendering itself is not reached through its parent, so it reconciles its own
 * entries and restores the order of its own run of nodes inside a parent it shares with its
 * siblings. `reorderChildren` takes both halves of what that needs: the trailing anchor, so
 * insertions land inside the block, and the previous order as the position map.
 */
export function refreshComponentRegion(component: BaseComponent): void {
  // What this render takes out is this component's: a ref's callback that throws as it goes goes to it.
  const before = renderingFor(component);
  try {
    refreshRegionOf(component);
  } finally {
    renderingFor(before);
  }
}

function refreshRegionOf(component: BaseComponent): void {
  const region = component[COMPONENT_RUNTIME].region;
  if (region === undefined) return;
  const parent = region.parent;
  if (parent === undefined) return;

  /**
   * What this block holds right now, DERIVED rather than remembered, and read before anything moves.
   *
   * `entries` still describe the previous pass at this point — the reconcile below replaces them —
   * and every region keeps its own entries current, so flattening walks into a descendant that
   * re-rendered on its own and gets what is really in the document. That is the whole reason there is
   * no cached order: a cache is correct only for the region that last wrote it.
   */
  const before: ChildNode[] = [];
  flattenEntries(region.entries, before);
  if (__DEV__) checkStillPlaced(parent, before, component);

  /**
   * And the anchor comes from that same reading, BEFORE anything is unmounted, because the answer is
   * a NEIGHBOUR of the nodes about to go. Asked afterwards it saw a detached node, whose
   * `nextSibling` is `null` — which reads as "the end of the parent", so fresh markup was appended
   * past every later sibling. Measured on two `AsyncLoad`s side by side: they came back `[two][one]`.
   */
  const anchor = anchorAfterRegion(region, parent, before);

  const children = generateRenderOutput(component);
  const unclaimed: (EnhancedChildNode | DONE)[] = [];
  const result = reconcileAtTopLevel(children, region.entries, component, parent, unclaimed);
  region.entries = result.entries;

  // Before the reorder, for the reason the element path has: stale nodes still in the DOM make
  // correctly-placed ones look misplaced and cause pointless moves.
  unmountChildrenNodes(unclaimed, false);

  const ordered: ChildNode[] = [];
  flattenEntries(region.entries, ordered);

  if (result.changed || unclaimed.length > 0) {
    /**
     * The anchor is re-checked here, because the unmount above runs USER CODE.
     *
     * It is a NEIGHBOUR rather than one of this region's own nodes, and it has to be read before the
     * unmount — that is the fault the comment above it records. But the window between the two is a
     * `@destroyed`, and a `@destroyed` may take that neighbour out: a dropped child whose `Portal`
     * aimed at this same parent disposes its block, and the block's opening anchor IS the node that
     * was captured. Measured: `NotFoundError: The child can not be found in the parent`, thrown out
     * of the re-render, with the markup this pass produced never reaching the page at all.
     *
     * A detached anchor answers the same question the empty case answers, so the search runs again
     * rather than falling back to `null` — `null` means the end of the parent, which is what put
     * fresh markup past every later sibling in the first place.
     */
    const stillThere = anchor === null || anchor.parentNode === (parent as unknown as ParentNode);
    reorderChildren(parent, ordered, stillThere ? anchor : anchorAfterRegion(region, parent, ordered), before);
  }
}

/**
 * The node a fresh child of this region has to land in front of.
 *
 * Cheap in the case that happens: the block owns nodes, so the node after its last one is the
 * answer and one property read finds it.
 *
 * The EMPTY block is the one that cannot be answered from the DOM — a component whose render
 * returned nothing owns no node, so there is nothing to read a `nextSibling` from, and its position
 * exists only in its parent's record. So the record is walked, in order, and the first node past
 * this region is taken. `null` means the end of the parent, which is what `insertBefore` wants for
 * an append. This is the only place the framework searches for a position rather than carrying one,
 * and it is reached only on the render where an empty component starts producing markup.
 */
function anchorAfterRegion(region: ComponentRegion, parent: ChildNode, held: readonly ChildNode[]): ChildNode | null {
  const last = held[held.length - 1];
  if (last !== undefined) return last.nextSibling;

  const own = (parent as EnhancedChildNode)[CHILD_RECORD];
  if (own !== undefined) {
    const found = nextNodeAfter(own, region);
    if (found !== NOT_IN_RECORD) return found;
  }

  /**
   * A `ChildrenRegion`'s block, whose record is its own rather than the parent's.
   *
   * A portalled component is not in the target's record at all, so the search above cannot find it —
   * and answering `null` means "the end of the parent", which put the node PAST every other block in
   * a shared target. It escaped its own anchors, so `dispose()` did not take it away with the rest.
   *
   * The block publishes its record on its opening anchor, and the answer inside a block that has
   * nothing after this region is the block's CLOSE: that is what keeps the node inside its own
   * anchors, and it is the same node `ChildrenRegion` reorders against.
   */
  for (const child of parent.childNodes) {
    if (child.nodeType !== 8) continue;
    const block = (child as EnhancedChildNode)[CHILD_RECORD];
    if (block === undefined) continue;
    const found = nextNodeAfter(block, region);
    if (found !== NOT_IN_RECORD) return found ?? blockCloseOf(child) ?? null;
  }

  return null;
}

/**
 * This element's OWN children, with any block it merely HOSTS left out.
 *
 * An element may hold a `ChildrenRegion`'s block — a `Portal` aimed at a node in the owner's own
 * render, which is how "inline" is done, or the `Head` hook's tags in a head that also holds the
 * shell's. A block keeps its record on its opening anchor rather than on the element, because a
 * target is SHARED and cannot be any one region's, so this element's record says nothing about it.
 *
 * Read as ordinary children, the whole block becomes this render's leftovers: its anchors and nodes
 * are unmounted, and `releaseChildRecord` on the anchor runs `@destroyed` for every component inside
 * it while the region still believes them mounted. A node inside it can also be CLAIMED rather than
 * removed, when it matches a tag this element renders — the same origin, because the same component
 * built both.
 *
 * BOTH child paths need this, which is what the first version of it got wrong: only the pool path
 * had it, and the record path fell back to `childNodes` whenever the element momentarily owned no
 * region — measured, the portalled component was destroyed on the next render that brought a
 * component back, and the block's detached close anchor then threw `NotFoundError` out of the
 * region's own reorder.
 *
 * The block publishes where it ends (`BLOCK_CLOSE`) on the anchor a walk meets first, so the run is
 * skipped in one pass. A comment is left out either way: nothing in a vnode list can claim one, and
 * removing one is never this element's business.
 */
function ownChildNodes(parent: ChildNode): EnhancedChildNode[] {
  const own: EnhancedChildNode[] = [];
  let skipUntil: ChildNode | undefined;
  // Walked by sibling, never through `childNodes`: a browser keeps the `NodeList` that read creates on
  // the element for as long as the element lives. Measured in Chrome after creating 1,000 rows of
  // five components: two cached lists per row, about 160 B each, read once while building and never
  // again.
  for (
    let child = parent.firstChild as EnhancedChildNode | null;
    child !== null;
    child = child.nextSibling as EnhancedChildNode | null
  ) {
    if (skipUntil !== undefined) {
      if (child === skipUntil) skipUntil = undefined;
      continue;
    }
    if (child.nodeType === 8) {
      skipUntil = blockCloseOf(child);
      continue;
    }
    own.push(child);
  }
  return own;
}

/** The closing anchor of the block published on this opening one. See `BLOCK_CLOSE`. */
export function blockCloseOf(open: Node): ChildNode | undefined {
  return (open as unknown as { [BLOCK_CLOSE]?: ChildNode })[BLOCK_CLOSE];
}

/** Says the region is not in this record at all, which is not the same as "nothing follows it". */
const NOT_IN_RECORD = Symbol("notInRecord");

/**
 * The first node after `region` within `entries`, `null` when it is there with nothing after it, and
 * `NOT_IN_RECORD` when it is not in this record.
 *
 * The three answers have to be told apart. Collapsing the last two into `null` is what let a
 * portalled component — absent from the parent's record — be read as "found, and last", which is an
 * append at the end of the parent.
 *
 * The search is over the record in DOCUMENT order, and it does not stop at the level the region sits
 * on: a nested region that holds the region and nothing after it answers nothing, and the answer is
 * then the next entry of the level ABOVE. Reading that "nothing" as the final answer is what made an
 * empty component one level down append past its owner's later siblings — measured on
 * `<div><Wrapper /><u>after</u></div>`, where `Wrapper` renders the empty component and its first
 * markup landed as `<u>after</u><b>here</b>`.
 *
 * So `walk` returns a NODE or nothing, and whether the region was seen at all is `passed`, which is
 * shared across the levels — the same flag that keeps a node BEFORE the region from being returned by
 * a recursion into an earlier sibling region.
 */
function nextNodeAfter(entries: RecordEntry[], region: ComponentRegion): ChildNode | null | typeof NOT_IN_RECORD {
  let passed = false;

  const walk = (level: RecordEntry[]): ChildNode | null => {
    for (const entry of level) {
      if (entry === (region as RecordEntry)) {
        passed = true;
        continue;
      }
      if (isRegion(entry)) {
        const found = walk(entry.entries);
        if (found !== null) return found;
        continue;
      }
      if (passed) return entry;
    }
    return null;
  };

  const answer = walk(entries);
  return passed ? answer : NOT_IN_RECORD;
}

/**
 * Builds a child WITHOUT putting it in the document.
 *
 * Used by the children diff, where insertion is deliberately left to
 * `reorderChildren` — which runs after the unclaimed nodes have been unmounted.
 * Appending here instead meant a replacement was in the document while the node
 * it replaces was still being torn down, so `@destroyed` saw both: measured as
 * `document: 1|2` where it must see only `1`.
 *
 * `parent` is taken but not written to: the DEV placement check needs to know
 * where the node is going, and this is the only moment both are in hand.
 */
function buildDetachedNode(
  vchild: ComponentChild,
  placeholderComponent: MaybeComponent,
  parent: ChildNode,
): ChildNode | undefined {
  try {
    if (typeof vchild === "string") {
      return document.createTextNode(vchild);
    }

    const diff = diffAndMerge(vchild, placeholderComponent, undefined);
    if (__DEV__) checkNesting(parent, diff);
    return diff;
  } catch (e) {
    errorHandler(e, placeholderComponent);
  }
}

/**
 * The children of an element built this pass — elements and text, no region among them. What
 * `applyDiffOnChildren` and `reorderChildren` do for it, without the reading: no pool of existing
 * children to claim from (there are none), no positions to keep (nothing is placed), each node appended
 * in order. Each is stamped as `claimOrMount` stamps one it builds — see `stampBuilt`.
 */
function appendBuiltChildren(vnodeChildren: unknown[], placeholderComponent: MaybeComponent, parent: ChildNode): void {
  if (__DEV__) lintChildKeys(vnodeChildren, placeholderComponent);
  // An element with no children shares one empty record: a leaf builds no array to say it holds nothing.
  if (vnodeChildren.length === 0) {
    (parent as Placed)[PLACED] = NO_CHILDREN;
    return;
  }
  // The first child is kept on its own, and an array is built only when a second one comes.
  let first: ChildNode | undefined;
  let placed: ChildNode[] | undefined;
  for (let slot = 0; slot < vnodeChildren.length; slot++) {
    const vchild = filterVirtualChild(vnodeChildren[slot]);
    if (vchild === undefined) continue;
    const node = buildDetachedNode(vchild, placeholderComponent, parent);
    if (node === undefined) continue;
    stampBuilt(node, slot, typeof vchild !== "string" && vchild.attributes?.key != null);
    // Before a block hosted here, as `reorderChildren` places a child: a portal aimed at this element can
    // put its block in while a child is being built, and the element's own children come first. Asked for
    // each child, because building the next one can move or take away the block.
    const block = firstHostedBlock(parent);
    if (block === null) parent.appendChild(node);
    else parent.insertBefore(node, block);
    if (first === undefined) first = node;
    else if (placed === undefined) placed = [first, node];
    else placed.push(node);
  }
  (parent as Placed)[PLACED] = placed ?? first ?? NO_CHILDREN;
}

/**
 * The children of an element built this pass, regions among them — a list, a component. The level is built
 * (`reconcileEntries` with no previous record builds each child in order), recorded on the element as a
 * region-holding element's children are, and its nodes appended in order: the element is new, so it holds
 * nothing to read, unmount or move.
 */
function appendBuiltRegions(
  vnodeChildren: unknown[],
  placeholderComponent: MaybeComponent,
  parent: EnhancedChildNode,
): void {
  if (__DEV__) lintChildKeys(vnodeChildren, placeholderComponent);
  const unclaimed: (EnhancedChildNode | DONE)[] = [];
  const result = reconcileEntries(vnodeChildren, NO_ENTRIES, undefined, placeholderComponent, parent, unclaimed);
  parent[CHILD_RECORD] = result.entries;
  appendEntries(result.entries, parent);
}

/** Every node of a record, in order, into `parent` — before a block hosted there, as `appendBuiltChildren` places one. */
function appendEntries(entries: readonly RecordEntry[], parent: ChildNode): void {
  for (const entry of entries) {
    if (isRegion(entry)) {
      appendEntries(entry.entries, parent);
      continue;
    }
    const block = firstHostedBlock(parent);
    if (block === null) parent.appendChild(entry);
    else parent.insertBefore(entry, block);
  }
}

/**
 * The children the diff placed in an element last pass, in order — what the next pass claims from,
 * rather than the page's `childNodes`, the way an element's attributes are compared with what was
 * written on it (`WRITTEN` in Attribute.ts). A region keeps its own record instead (`CHILD_RECORD`).
 *
 * A child someone else ADDED is no child the diff placed, so it stays where they put it. A child
 * someone else TOOK OUT, or REPLACED — `textContent` written, `document.title` set — is not in the element
 * any more: then the record is not trusted for that pass and the page is read, as before the record
 * existed, so the replacement is claimed rather than a second copy built beside it. One `parentNode` read
 * per child, against a NodeList read per child.
 */
const PLACED = Symbol("placed");

/** The record of an element built with no children. Read, sliced, never written. */
const NO_CHILDREN: readonly ChildNode[] = Object.freeze([]);

/** One child on its own — the commonest element holds one, a text or a link — and an array past that. */
type Placed = { [PLACED]?: ChildNode | readonly ChildNode[] };

/**
 * The record of an element's children written from outside this diff, as `appendBuiltChildren` writes it
 * for one it built: by HYDRATION, for the children it adopted, and by a compiled element's text hole, for
 * the text node it wrote into, when it turns to children. Without it the next pass reads the page, and a
 * child some other code added since — a chart library's `<canvas>` in a `<div ref>` — is taken out as one
 * the render no longer names.
 */
export function recordPlaced(parent: ChildNode, placed: readonly ChildNode[]): void {
  (parent as Placed)[PLACED] = placed.length === 0 ? NO_CHILDREN : placed.length === 1 ? placed[0] : placed;
}

/**
 * The reorder for an element's own children, from the record the pass claimed from. Asked again here
 * whether it still holds: a `@destroyed` or a ref's callback that ran during the pass can take a child
 * out, and then the page is where the order is read.
 */
function reorderPlaced(
  parent: ChildNode,
  orderedNodes: ChildNode[],
  record: Placed[typeof PLACED],
  pool: readonly (EnhancedChildNode | DONE)[],
): void {
  if (record === undefined || !stillPlaced(record, parent, pool)) return reorderChildren(parent, orderedNodes);
  if (Array.isArray(record)) return reorderChildren(parent, orderedNodes, null, record);
  // A lone child placed again where it was is the commonest pass, and it moves nothing.
  if (orderedNodes.length === 1 && orderedNodes[0] === record) return;
  reorderChildren(parent, orderedNodes, null, [record as ChildNode]);
}

/**
 * Whether every child the record names is still in `parent` — or, given the pass's `pool`, every child the
 * pass KEPT: the pool is the record, index for index, with each child the pass claimed marked `DONE`, and
 * the rest it dropped and has just taken out.
 */
function stillPlaced(
  record: ChildNode | readonly ChildNode[],
  parent: Node,
  pool?: readonly (EnhancedChildNode | DONE)[],
): boolean {
  if (!Array.isArray(record)) {
    return (pool !== undefined && pool[0] !== DONE) || (record as ChildNode).parentNode === parent;
  }
  for (let i = 0; i < record.length; i++) {
    if (pool !== undefined && pool[i] !== DONE) continue;
    if (record[i].parentNode !== parent) return false;
  }
  return true;
}

/**
 * A node built this instant carries no slot, so there is nothing to read and nothing to clear — only an
 * unkeyed child has anything to write. See `stampSlot` for why a keyed one carries none.
 */
function stampBuilt(node: ChildNode, slot: number, keyed: boolean): void {
  if (!keyed) (node as EnhancedChildNode)[SLOT_SYM] = slot;
}

function executeChangesOnStringNode(
  vnode: VNodeString,
  placeholderComponent: MaybeComponent,
  maybeenhancedNode: MaybeEnhancedNode | EnhancedChildNode,
) {
  // A compiled block, which `@ramonda/build` writes for a tree of host elements — see `core/block.ts`.
  if (blockOf(vnode) !== undefined) {
    return applyBlock(vnode as BlockVNode, maybeenhancedNode as Element | undefined, placeholderComponent);
  }
  // A node a compiled block made holds that block's static parts and its record: an element of the same
  // tag and key that is not that block — an uncompiled branch the key matched — is built afresh.
  const built = maybeenhancedNode?.nodeName !== vnode.name || blockStateOf(maybeenhancedNode) !== undefined;
  const enhancedNode = built ? createElement(vnode) : maybeenhancedNode;

  // The side this element is being built for, taken from the component that owns it rather than
  // from the module-level flag: `renderEnv` is restored before the first `await`, so a re-render
  // drained later would read "client" whichever side it is really on. The runtime's `env` is
  // inherited down the tree and survives the drain — see `createComponent`.
  const onServer = placeholderComponent?.[COMPONENT_RUNTIME]?.env === "server";

  // The ref's callback of an element built here runs once its children are built — see `holdCallbacks`.
  if (built && vnode.attributes?.ref != null) {
    const mark = holdCallbacks(false, placeholderComponent);
    try {
      applyChangesOnAttributes(enhancedNode, vnode.attributes, onServer, built);
      diffChildrenOf(enhancedNode, vnode.children, placeholderComponent, built);
    } catch (error) {
      dropCallbacks(mark);
      throw error;
    }
    runCallbacks(mark);
    return enhancedNode;
  }
  applyChangesOnAttributes(enhancedNode, vnode.attributes, onServer, built);
  diffChildrenOf(enhancedNode, vnode.children, placeholderComponent, built);
  return enhancedNode;
}

/**
 * Brings an element's children into line with `vnodeChildren` — the element diff's second half, and a
 * compiled block's for an element whose children are a hole (see `core/block.ts`). `built` says the
 * element was created this pass and holds nothing yet.
 */
export function diffChildrenOf(
  enhancedNode: ChildNode,
  vnodeChildren: unknown[],
  placeholderComponent: MaybeComponent,
  built: boolean,
): void {
  // A new element has no children to claim, keep or move: each is built and appended, in order. Those
  // that are regions — a list, a component — keep the path that knows them.
  if (built) {
    if ((vnodeChildren as { [HAS_REGION]?: boolean })[HAS_REGION] === true) {
      appendBuiltRegions(vnodeChildren, placeholderComponent, enhancedNode as EnhancedChildNode);
    } else {
      appendBuiltChildren(vnodeChildren, placeholderComponent, enhancedNode);
    }
    return;
  }

  const { cloneChildren, orderedNodes, previousOrder } = applyDiffOnChildren(
    vnodeChildren,
    placeholderComponent,
    enhancedNode,
  );

  // Unmount before reordering: stale nodes still in the DOM would make
  // correctly-placed nodes look misplaced and cause pointless moves.
  unmountChildrenNodes(cloneChildren, false);
  if (orderedNodes !== null) {
    reorderPlaced(enhancedNode, orderedNodes, previousOrder, cloneChildren);
    // Kept while the children are plain; a region keeps its own record, and this one would only hold the
    // nodes of before it. The pass that leaves the region writes it again from what it placed.
    const placed =
      (enhancedNode as EnhancedChildNode)[CHILD_RECORD] !== undefined
        ? undefined
        : orderedNodes.length === 1
          ? orderedNodes[0]
          : orderedNodes.length === 0
            ? NO_CHILDREN
            : orderedNodes;
    // A lone child placed again is the same record, and a write on a node costs more than a read.
    if ((enhancedNode as Placed)[PLACED] !== placed) (enhancedNode as Placed)[PLACED] = placed;
  }
}

function createElement(vnodeString: VNodeString): SVGElement | HTMLElement {
  // Stamped at CREATION only. A component re-rendering itself produces a fresh
  // host vnode carrying its OWN id, and writing that on every update would erase
  // the origin buildComponent set — the caller's id, which is the one that
  // matters for matching.
  if (vnodeString.attributes[IS_SVG]) {
    const node: EnhancedSVGElement = document.createElementNS(svgNamespaceUri, vnodeString.name);
    node[IS_SVG] = true;
    node[ORIGIN_SYM] = vnodeString[ORIGIN_SYM];
    return node;
  }

  /**
   * Lowercased HERE, at creation, rather than left uppercase on the vnode.
   *
   * `h` uppercases an HTML tag on purpose: a real node reports `nodeName` in uppercase, the diff
   * compares against it on every pass, and doing the conversion once at construction beats doing it
   * on every comparison. So the vnode keeps its uppercase name and the hot path is untouched.
   *
   * But `createElement` is not the hot path — an element is built once and diffed many times — and
   * what it is given is what a partial DOM will serialize. A browser and jsdom lowercase a created
   * element's local name in an HTML document, so we have been leaning on them to normalise; linkedom
   * keeps what it is handed, and served `<DIV id="page">`. Valid HTML, and identical once parsed
   * (measured), but nobody should open view-source on a page we served and find it shouting.
   *
   * The SVG branch above must NOT get this: SVG names are case-sensitive — `linearGradient`,
   * `clipPath`, `foreignObject` — and `h` never uppercases them for exactly that reason.
   */
  const node = document.createElement(vnodeString.name.toLowerCase()) as EnhancedHTMLNode;
  node[ORIGIN_SYM] = vnodeString[ORIGIN_SYM];
  return node;
}

export function filterVirtualChild(rawChild: unknown): ComponentChild | undefined {
  const typeofChild = typeof rawChild;
  if (
    // Loose on purpose: one check for both null and undefined.
    rawChild == null ||
    typeofChild === "boolean" ||
    typeofChild === "function"
  )
    return;
  if (typeofChild !== "string" && typeofChild !== "object") {
    // A number, a bigint or a symbol: everything left here has a `toString`, which the
    // `typeof` above is what establishes.
    return String(rawChild) as ComponentChild;
  }
  return rawChild as ComponentChild;
}

/** What a children pass hands the reorder: the pool's leftovers, the order wanted, and what it claimed from. */
interface ChildrenPass {
  cloneChildren: (EnhancedChildNode | DONE)[];
  orderedNodes: ChildNode[] | null;
  /** The plain path's record, when the element had one: a lone child on its own, or several in order. */
  previousOrder?: ChildNode | readonly ChildNode[];
}

function applyDiffOnChildren(
  vnodeChildren: unknown[],
  placeholderComponent: MaybeComponent,
  enhancedNode: ChildNode,
): ChildrenPass {
  if (__DEV__) {
    lintChildKeys(vnodeChildren, placeholderComponent);
  }

  const owner = enhancedNode as EnhancedChildNode;
  // O(1): `flattenMixedArray` marked the array when it kept a region in it — a list, or a
  // component. The record check catches the render where the last one just disappeared.
  const hasRegion = (vnodeChildren as { [HAS_REGION]?: boolean })[HAS_REGION] === true;

  if (hasRegion || owner[CHILD_RECORD] !== undefined) {
    return applyDiffWithRegions(vnodeChildren, placeholderComponent, owner, hasRegion);
  }

  /**
   * The pool to claim from: the children the last pass placed (`PLACED`), while every one of them is still
   * here. Otherwise — an element no pass placed into, or one whose children someone took out — this
   * element's children read from the page, MINUS the ones it does not own.
   *
   * An element may hold a `ChildrenRegion`'s block — a `Portal` aimed at a node in the owner's own
   * render, which is how "inline" is done, and the `Head` hook's tags in a head that also holds the
   * shell's. A block keeps its record on its opening anchor rather than on the element, because a
   * target is SHARED and cannot be any one region's, so this element's record says nothing about it.
   *
   * Read as ordinary children, the whole block is this render's leftovers: its anchors and nodes are
   * unmounted, and `releaseChildRecord` on the anchor runs `@destroyed` for every component inside
   * it while the portal still believes them mounted. Measured on a portal aimed at a `<section>` the
   * owner renders: the block was gone on the render that placed it. A node inside it can also be
   * CLAIMED rather than removed, when it happens to match a tag this element renders — the same
   * origin, because the same component built both.
   *
   * The block publishes where it ends (`BLOCK_CLOSE`) on the anchor a walk finds first, so the run
   * is skippable in one pass. A comment is left out either way: nothing in a vnode list can claim
   * one, and removing one is never this element's business.
   */
  const record = (owner as Placed)[PLACED];
  const previousOrder = record !== undefined && stillPlaced(record, owner) ? record : undefined;
  if (__DEV__ && record !== undefined && previousOrder === undefined) {
    checkStillPlaced(owner, record, placeholderComponent);
  }
  const cloneChildren: (EnhancedChildNode | DONE)[] =
    previousOrder === undefined
      ? ownChildNodes(enhancedNode)
      : Array.isArray(previousOrder)
        ? (previousOrder as EnhancedChildNode[]).slice()
        : [previousOrder as EnhancedChildNode];
  const keyIndex: KeyIndex = { map: null, shared: false, written: null, source: cloneChildren, firstFree: 0 };

  // The nodes the vnode list wants, in its order. Feeds the reorder pass.
  const orderedNodes: ChildNode[] = [];

  /**
   * Where in the POOL to look first — the count of children that actually became nodes.
   *
   * `filterVirtualChild` drops `null`, `undefined` and booleans, and none of them leaves a
   * node behind, so the pool is shorter than the vnode list by however many holes precede a
   * child. This is only the guess, though; `i` is the identity. The two agree on every render
   * where no conditional sibling changed, which is what keeps the common path free.
   */
  let position = 0;

  for (let i = 0; i < vnodeChildren.length; i++) {
    const vchild = filterVirtualChild(vnodeChildren[i]);
    if (vchild === undefined) continue;

    const node = claimOrMount(vchild, position++, i, placeholderComponent, enhancedNode, cloneChildren, keyIndex);
    if (node) orderedNodes.push(node);
  }

  return { cloneChildren, orderedNodes, previousOrder };
}

/** The pool of a level being built: empty, and never written — nothing is claimed from it or added to it. */
const NO_POOL: readonly (EnhancedChildNode | DONE)[] = Object.freeze([]);
/** The key index of a level being built: nothing to find. Its map stays empty, since its pool is. */
const NO_KEY_INDEX: KeyIndex = {
  map: new Map(),
  shared: false,
  written: null,
  source: NO_POOL as (EnhancedChildNode | DONE)[],
  firstFree: 0,
};

/** A child built in `slot` of a level being built — what `claimOrMount` does when it finds no node for it. */
function buildInSlot(
  vchild: ComponentChild,
  slot: number,
  placeholderComponent: MaybeComponent,
  parent: ChildNode,
): ChildNode | undefined {
  const mounted = buildDetachedNode(vchild, placeholderComponent, parent);
  if (mounted) stampBuilt(mounted, slot, typeof vchild !== "string" && vchild.attributes?.key != null);
  return mounted;
}

/**
 * The key -> position index, built the first time something actually needs it.
 *
 * Most renders never do: a list that has not reordered finds every child at the
 * position it was already in. Building the index up front cost a `String()` and
 * a `Map.set` per child on every render, which made a KEYED list measurably
 * SLOWER to update than the same list unkeyed — 20-30ms against 16-18ms on 3000
 * items — because the unkeyed path hits its preferred position with no
 * allocation at all.
 */
interface KeyIndex {
  /** Where each key's node is — every node of a key two share (RMD002), in their order. See `keyIndexOf`. */
  map: Map<string, Slots> | null;
  /**
   * Whether the index holds a key two nodes share. Until it does, a child found at its own place takes it as it
   * always did, with no lookup: only a shared key has an earlier node another child must take first.
   */
  shared: boolean;
  /**
   * For a key two nodes share: the position, in its key's places, of each node a vnode was written into — so a clean
   * row finds its own node in one step, or learns in one step that another row took it. Without it, every clean row
   * behind a new one of its key searched all of that key's places: 5.5 million steps for 10,000 rows of three keys.
   */
  written: Map<unknown, number> | null;
  source: (EnhancedChildNode | DONE)[];
  /**
   * Everything below this is claimed, so the backward slot search stops here.
   *
   * A claimed entry can never be matched again, and children are walked in ascending order, so
   * the run of `DONE` at the front of the pool only grows. Without this, appending 100 rows to
   * a list of 2900 walked all 2900 claimed entries for each of them — 290k steps to find
   * nothing, and 20% on that benchmark. The cursor only ever moves forward, so advancing it
   * costs one pass over the pool across the whole render, not one per child.
   */
  firstFree: number;
}

/**
 * Where the nodes of one key are: one place, or — for a key two children answer (RMD002) — every place, in their
 * order. The first child with the key takes the first, each later one the next: none takes another's node.
 */
type Slots = number | SlotList;

/**
 * Every place of a key two nodes share, in order. A place is taken once its node is `DONE` in the pool, and `head`
 * moves past the taken ones at the front, so each take costs about one step however many places the key has — a key
 * shared by thousands of rows (`key={row.status}`) stays linear.
 */
interface SlotList {
  slots: number[];
  head: number;
  /**
   * For a key children of more than one kind share: where the search for each kind goes on from, past the places
   * taken and the nodes of other kinds — a node is of one kind for the whole pass. By `kindOf`: origin, then
   * template or tag. Made on the first search by kind.
   */
  kinds?: Map<unknown, Map<unknown, number>>;
}

/** A text child's kind: it is similar to every text node. */
const TEXT_KIND = Symbol("text");

/**
 * What decides, for one key, which nodes `vchild` is similar to — everything `areSimilarNodes` compares but the key:
 * a text child matches text nodes; an element its origin, and its template when it has one, else its tag.
 */
function kindOf(vchild: ComponentChild): [unknown, unknown] {
  if (typeof vchild === "string") return [TEXT_KIND, TEXT_KIND];
  return [vchild[ORIGIN_SYM], blockOf(vchild)?.template ?? vchild.name];
}

/**
 * Whether the place at `k` of `list` is still free. Its node in the pool says: every path that takes a node of a
 * key two share marks it `DONE`, as each takes only a node of its own kind, which the diff keeps.
 */
function freeAt(list: SlotList, k: number, source: (EnhancedChildNode | DONE)[]): boolean {
  return source[list.slots[k]] !== DONE;
}

/** The first free position of `list`, moving its head past the taken ones. */
function liveHead(list: SlotList, source: (EnhancedChildNode | DONE)[]): number {
  let k = list.head;
  while (k < list.slots.length && !freeAt(list, k, source)) k++;
  list.head = k;
  return k;
}

function keyIndexOf(index: KeyIndex): Map<string, Slots> {
  let map = index.map;
  if (map === null) {
    map = new Map<string, Slots>();
    const source = index.source;
    for (let i = 0; i < source.length; i++) {
      const entry = source[i];
      // Already claimed this pass: it cannot be matched again, and leaving it
      // out is what keeps a late lookup from pointing at a taken node.
      if (entry === DONE) continue;
      const key = entry[KEY_SYM];
      if (key == null) continue;
      // One write a key, as when no key could be shared: a write that does not grow the map found a key two share,
      // and only then are its places gathered, in a second walk.
      const size = map.size;
      map.set(String(key), i);
      if (map.size === size) index.shared = true;
    }
    if (index.shared) index.written = gatherShared(map, source);
    index.map = map;
  }
  return map;
}

/**
 * Every place of each key two nodes share, in their order — the first walk kept only the last of them — and, for each
 * of those nodes a vnode was written into, its position among its key's places. See `KeyIndex.written`.
 */
function gatherShared(map: Map<string, Slots>, source: (EnhancedChildNode | DONE)[]): Map<unknown, number> {
  const seen = new Set<string>();
  const written = new Map<unknown, number>();
  for (let i = 0; i < source.length; i++) {
    const entry = source[i];
    if (entry === DONE) continue;
    const key = entry[KEY_SYM];
    if (key == null) continue;
    const asString = String(key);
    if (!seen.has(asString)) {
      seen.add(asString);
      map.set(asString, i);
      continue;
    }
    let at = map.get(asString) as Slots;
    if (typeof at === "number") {
      const from = (source[at] as WrittenFrom)[WRITTEN_FROM];
      if (from !== undefined) written.set(from, 0);
      at = { slots: [at], head: 0 };
      map.set(asString, at);
    }
    const from = (entry as WrittenFrom)[WRITTEN_FROM];
    if (from !== undefined) written.set(from, at.slots.length);
    at.slots.push(i);
  }
  return written;
}

/**
 * The first unclaimed place of a key's nodes holding a node `vchild` could be — of its kind. A node of another kind
 * under a key two share is no earlier claim on this child's node.
 */
function firstSimilarSlot(
  map: Map<string, Slots>,
  key: string,
  cloneChildren: (EnhancedChildNode | DONE)[],
  vchild: ComponentChild,
): number | undefined {
  const at = map.get(key);
  if (at === undefined) return undefined;
  if (typeof at === "number") {
    const node = cloneChildren[at];
    return node !== DONE && areSimilarNodes(node, vchild) ? at : undefined;
  }
  const [origin, shape] = kindOf(vchild);
  const kinds = (at.kinds ??= new Map());
  let byShape = kinds.get(origin);
  if (byShape === undefined) kinds.set(origin, (byShape = new Map()));
  let k = Math.max(byShape.get(shape) ?? 0, liveHead(at, cloneChildren));
  for (; k < at.slots.length; k++) {
    if (!freeAt(at, k, cloneChildren)) continue;
    if (areSimilarNodes(cloneChildren[at.slots[k]] as EnhancedChildNode, vchild)) break;
  }
  // Every place before `k` is taken or of another kind, for every later child of this kind too.
  byShape.set(shape, k);
  return k < at.slots.length ? at.slots[k] : undefined;
}

/**
 * Takes `slot` out of the places of a key's nodes, once its node is claimed. A key one node answers is dropped; a
 * place of a key two share is taken by the node's `DONE`, which its caller writes.
 */
function takeSlot(map: Map<string, Slots>, key: string, slot: number): void {
  if (map.get(key) === slot) map.delete(key);
}

/**
 * Claims one child from `cloneChildren` — by position, then by key, then by
 * shape — or mounts it. Shared by both paths, so a list's items are reconciled
 * by exactly the same rules as any other child; the ONLY difference is which
 * pool and which key index they are handed, and that is what keeps lists apart.
 */
function claimOrMount(
  vchild: ComponentChild,
  preferredIndex: number,
  slot: number,
  placeholderComponent: MaybeComponent,
  parent: ChildNode,
  cloneChildren: (EnhancedChildNode | DONE)[],
  keyIndex: KeyIndex,
): ChildNode | undefined {
  let matchedIndex = -1;
  /** The matched node already records this slot, so there is nothing to write back. */
  let slotIsCurrent = false;

  const key = typeof vchild === "string" ? undefined : vchild.attributes?.key;
  const keyed = key != null;

  // 1. The position this child already occupied. `areSimilarNodes` enforces key
  //    equality, so this is safe for keyed children too — and it is the case
  //    that actually happens, so it must cost nothing.
  //
  //    For an UNKEYED child the position is only a guess at where its slot went, so the
  //    node has to agree that the slot is its own. One property read, and it is true on
  //    every render where no conditional sibling appeared or disappeared — which is
  //    almost all of them. A keyed child skips the question: the key is a stronger
  //    identity than the slot, and it is allowed to move.
  //
  //    The slot is read ONCE here and the answer carried to the write-back below. Reading
  //    it again there would be a second property read per child on the hottest path in the
  //    diff, to re-derive something already known.
  if (preferredIndex < cloneChildren.length) {
    const candidate = cloneChildren[preferredIndex];
    if (candidate !== DONE && areSimilarNodes(candidate, vchild)) {
      if (keyed) {
        // Its own key's node — unless an earlier node of a key two answer, of this child's kind, is still
        // unclaimed: that one is the earlier child's, and this one takes the next. Asked only once the index
        // exists, which a child that moved builds; until then every earlier child took its own place.
        const map = keyIndex.map;
        if (map === null || !keyIndex.shared) matchedIndex = preferredIndex;
        else {
          const asString = String(key);
          const first = firstSimilarSlot(map, asString, cloneChildren, vchild);
          if (first === undefined || first === preferredIndex) {
            matchedIndex = preferredIndex;
            if (first !== undefined) takeSlot(map, asString, preferredIndex);
          }
        }
      } else {
        const recorded = candidate[SLOT_SYM];
        if (recorded === slot) {
          matchedIndex = preferredIndex;
          slotIsCurrent = true;
        } else if (recorded === undefined) {
          // Never diffed: a node the client adopted from server-rendered markup. Positional
          // matching is all there is, exactly as before, and claiming it is what stamps it.
          matchedIndex = preferredIndex;
        }
      }
    }
  }

  // 2. It moved: now the index is worth building.
  if (matchedIndex === -1 && keyed) {
    const asString = String(key);
    const map = keyIndexOf(keyIndex);
    // A node of the key of this child's kind only, however many share it: a node of another kind stays for a child
    // of its own kind, or is unmounted with the rest, as replacing it would have done.
    const childIndex = firstSimilarSlot(map, asString, cloneChildren, vchild);
    if (childIndex !== undefined) {
      matchedIndex = childIndex;
      takeSlot(map, asString, childIndex);
    }
  }

  // 3. Unkeyed only. A key is an identity the developer asserted, so no key
  //    match means no match — falling back to shape would let a keyed element
  //    adopt a differently-keyed node's state. `areSimilarNodes` rejects those
  //    anyway, so for a keyed child the scan could only ever come back empty,
  //    after walking the whole list to find that out.
  if (matchedIndex === -1 && !keyed) {
    matchedIndex = findIndexOfSlot(vchild, cloneChildren, slot, preferredIndex, keyIndex);
  }

  const matched = matchedIndex > -1 ? cloneChildren[matchedIndex] : DONE;

  if (matched !== DONE) {
    if (typeof vchild === "string") {
      applyDiffOnTextNode(vchild, matched);
      if (!slotIsCurrent) stampSlot(matched, slot, keyed);
      cloneChildren[matchedIndex] = DONE;
      return matched;
    }

    // diffAndMerge can hand back a DIFFERENT node — a keyed match only proves
    // the key is the same, so the component definition may have changed. When
    // it does, the old node stays unclaimed and gets unmounted below.
    const next = diffAndMerge(vchild, placeholderComponent, matched);
    // A replacement is a different node and knows nothing, so what was read off the old one
    // does not carry over to it.
    if (!slotIsCurrent || next !== matched) stampSlot(next as EnhancedChildNode, slot, keyed);
    if (next === matched) cloneChildren[matchedIndex] = DONE;
    return next;
  }

  // Built, not inserted: `reorderChildren` places it, after the nodes this
  // render drops have been unmounted. See buildDetachedNode.
  const mounted = buildDetachedNode(vchild, placeholderComponent, parent);
  if (mounted) stampBuilt(mounted, slot, keyed);
  cloneChildren.push(DONE);
  return mounted;
}

/**
 * Records the slot — for an unkeyed child, and only when it is news.
 *
 * **Only when it is news**, because a slot changes when a conditional sibling above this child
 * appears or disappears, and on every other render the node already knows its own. Storing it
 * anyway is a write to an expando on a DOM object for every child of every element on every
 * render, and writing one is far dearer than comparing one — the unconditional version was the
 * single largest cost this change added, and eliding it took the static-tree case back to where
 * it started. The read is the cheap half of the pair, so the read is what runs every time.
 *
 * **Unkeyed only**, because nothing ever asks a keyed node what slot it is in — a key is a
 * stronger identity, and a keyed child is allowed to move between slots. Stamping them meant
 * 3000 real writes on every rotation of a keyed list, for an answer no one reads. A keyed node
 * therefore carries no slot, and `findIndexOfSlot` walks past it rather than stopping.
 *
 * Exported for HYDRATION, which adopts nodes without going through the claim above and so used to
 * leave a whole page unstamped. The first update then matched those nodes by POSITION, and a child
 * appearing above them handed each one its neighbour's node: measured on a hydrated
 * `<span id="one">`/`<span id="two">` pair, where inserting a `<b>` in front left the text right and
 * the two nodes swapped — which is what carries focus, scroll and an uncontrolled input's value to
 * the wrong row.
 */
export function stampSlot(node: EnhancedChildNode, slot: number, keyed: boolean): void {
  if (keyed) {
    // It was unkeyed on an earlier render and a key has since been added: the old slot would
    // be a lie to any sibling scanning past it.
    if (node[SLOT_SYM] !== undefined) node[SLOT_SYM] = undefined;
    return;
  }
  if (node[SLOT_SYM] !== slot) node[SLOT_SYM] = slot;
}

/**
 * The node built for this slot last render, wherever it has ended up.
 *
 * Slots rise with position — a child later in the JSX is always later in the DOM — so the
 * search walks outward from the guess and stops the moment it passes the slot it wants. When
 * one conditional sibling appeared, that is one step. It does not scan the list.
 *
 * An unstamped node is stepped over rather than stopped at: keyed siblings carry no slot, and
 * a keyed child standing between two unkeyed ones must not hide them from each other.
 *
 * Returning -1 means no node was built for this slot, and the caller mounts a fresh one. That
 * is the whole point of the slot: a child appearing in the MIDDLE of same-shape siblings used
 * to find a neighbour's node by shape and take it, and neither the diff nor any diagnostic
 * could tell that apart from a legitimate move.
 *
 * The shape scan is still the answer when NOTHING in the pool is stamped — the first diff
 * after the client adopts a server-rendered tree, where positional matching is all there is.
 */
function findIndexOfSlot(
  vchild: ComponentChild,
  cloneChildren: (EnhancedChildNode | DONE)[],
  slot: number,
  preferredIndex: number,
  keyIndex: KeyIndex,
): number {
  const length = cloneChildren.length;
  let sawStamp = false;

  // Claimed entries at the front of the pool are behind us for good.
  let low = keyIndex.firstFree;
  while (low < length && cloneChildren[low] === DONE) low++;
  keyIndex.firstFree = low;

  for (let j = preferredIndex > low ? preferredIndex : low; j < length; j++) {
    const candidate = cloneChildren[j];
    if (candidate === DONE) continue;
    const recorded = candidate[SLOT_SYM];
    if (recorded === undefined) continue;
    sawStamp = true;
    if (recorded === slot) return areSimilarNodes(candidate, vchild) ? j : -1;
    if (recorded > slot) break;
  }

  for (let j = Math.min(preferredIndex, length) - 1; j >= low; j--) {
    const candidate = cloneChildren[j];
    if (candidate === DONE) continue;
    const recorded = candidate[SLOT_SYM];
    if (recorded === undefined) continue;
    sawStamp = true;
    if (recorded === slot) return areSimilarNodes(candidate, vchild) ? j : -1;
    if (recorded < slot) break;
  }

  // A stamped pool has answered: nothing here was built for this slot.
  if (sawStamp) return -1;

  return findIndexOfSimilarNodes(vchild, cloneChildren, preferredIndex, low);
}

/**
 * A record entry is either a DOM node or a region; only a region has `owner`.
 *
 * Deliberately blind to WHICH kind of region. A list and a component both own a contiguous run of
 * nodes and nest the same way, and every caller here — `flattenEntries`, `collectRegionNodes`,
 * `disposeRegions`, the previous-region map — asks only that one question. Two of them would be two
 * walks over the same tree answering it twice.
 */
/** Development only: whether a node the element's record names was taken out by other code — RMD068. */
function checkRecord(element: EnhancedChildNode, placed: Placed[typeof PLACED], owner: MaybeComponent): void {
  const record = element[CHILD_RECORD];
  if (record !== undefined) {
    const nodes: ChildNode[] = [];
    flattenEntries(record, nodes);
    checkStillPlaced(element, nodes, owner);
  } else if (placed !== undefined) checkStillPlaced(element, placed, owner);
}

export function isRegion(entry: RecordEntry): entry is ListRegion | ComponentRegion {
  return (entry as ListRegion).owner !== undefined;
}

/** Which kind. A component region carries the instance; a list carries its `source`. */
export function isComponentRegion(entry: ListRegion | ComponentRegion): entry is ComponentRegion {
  return (entry as ComponentRegion).instance !== undefined;
}
/**
 * The path for an element that owns at least one region — a list, or a component.
 *
 * Previous state comes from the element's record rather than from `childNodes`,
 * because the DOM has nowhere to say "these three nodes are that list".
 */
function applyDiffWithRegions(
  vnodeChildren: unknown[],
  placeholderComponent: MaybeComponent,
  enhancedNode: EnhancedChildNode,
  hasRegion: boolean,
) {
  // The fallback is reached on the render an element gains its FIRST region, and again on any render
  // after it momentarily owned none — the line below clears the record then. Both read the DOM, so
  // both have to leave a hosted block out of it: see `ownChildNodes`.
  //
  // An element whose children were plain until now has their record (`PLACED`): claimed from, as the plain
  // path claims from it, so a child some other code added is not read as one of this element's own.
  const placed = (enhancedNode as Placed)[PLACED];
  if (__DEV__) checkRecord(enhancedNode, placed, placeholderComponent);
  const previous =
    enhancedNode[CHILD_RECORD] ??
    ((placed !== undefined && stillPlaced(placed, enhancedNode)
      ? Array.isArray(placed)
        ? placed.slice()
        : [placed]
      : ownChildNodes(enhancedNode)) as unknown as RecordEntry[]);

  const unclaimed: (EnhancedChildNode | DONE)[] = [];
  const result = reconcileEntries(vnodeChildren, previous, undefined, placeholderComponent, enhancedNode, unclaimed);

  // Kept only while this element still owns a region — every other element pays nothing and keeps
  // reading childNodes exactly as before.
  enhancedNode[CHILD_RECORD] = hasRegion ? result.entries : undefined;

  // Nothing moved, mounted or unmounted, and every region reported itself
  // unchanged — so there is no order to restore and no reason to flatten.
  if (!result.changed && unclaimed.length === 0) {
    return { cloneChildren: unclaimed, orderedNodes: null };
  }

  const orderedNodes: ChildNode[] = [];
  flattenEntries(result.entries, orderedNodes);
  return { cloneChildren: unclaimed, orderedNodes };
}

/** What `holdsARegion` found for a children array, which settled markup hands back unchanged. */
const regionsBelow = new WeakMap<readonly unknown[], boolean>();

/**
 * Whether markup holds a `list()` ANYWHERE inside it — the one thing that changes on its own, without
 * the markup around it changing, and is reconciled by whoever holds the markup. A component changes
 * on its own too, but renders itself: a group of component rows is kept whole like any other.
 *
 * A plain GROUP, a nested array, is not one: it is markup like the rest and is looked into. That is
 * why this cannot lean on `HAS_REGION`, which `h` sets for a group as much as for a list. Once per
 * array: settled markup hands the same arrays back.
 */
export function holdsARegion(children: readonly unknown[]): boolean {
  const known = regionsBelow.get(children);
  if (known !== undefined) return known;
  let found = false;
  for (let i = 0; !found && i < children.length; i++) {
    const child = children[i];
    if (isListNode(child)) {
      const group = (child as { vnodes?: unknown }).vnodes;
      found = isLazyList(child) || !Array.isArray(group) || holdsARegion(group);
    } else if (isVNode(child) && child.type !== COMPONENT_TYPE) {
      // A component is not one: the same vnode object carries the same props, and what changes in it
      // on its own — its state, a list it renders — reports to the component, which renders itself.
      const inner = (child as { children?: unknown }).children;
      if (Array.isArray(inner)) found = holdsARegion(inner);
      // A compiled block's children are in its holes.
      const block = blockOf(child) !== undefined ? markupOf(child as BlockVNode) : undefined;
      for (let j = 0; !found && block !== undefined && j < block.length; j++) found = holdsARegion(block[j]);
    }
  }
  regionsBelow.set(children, found);
  return found;
}

/**
 * What a `list()` region reports to when an item's signal changes.
 *
 * The owner is the component whose render produced the descriptor — a plain
 * function has no `this`, but the diff knows exactly whose children it is
 * walking.
 */
export function listHostFor(owner: MaybeComponent): ListHost {
  return {
    reBuild: () => {
      if (owner) addTaskToQueue(owner);
    },
    // `||`, so a nameless owner reads as something rather than as a gap. `a list` rather than
    // `list` because the one message that uses this as a SUBJECT interpolates it bare — RMD002's
    // "Two rows rendered by …" — and every other use is a dedup key, where either reads the same.
    // The two absences take the same word on purpose: what the rows were rendered by IS a list.
    name: owner?.constructor.name || "a list",
    server: rendersOnServer(owner),
  };
}

/**
 * Reconciles one level of children against the entries that level held last
 * render, and **recurses for a list**, so a list inside a list inside a slot is
 * reconciled the same way at every depth.
 *
 * Plain children share one pool and one key index; each list gets its own,
 * scoped to itself. That scoping is what keeps two lists that both mint `f0`
 * from seeing each other, and what keeps a component's chrome out of reach of
 * content passed into it.
 */
/**
 * The previous record of a level that had none — a component's first render, a list's first rows. Shared,
 * and never written: `reconcileEntries` only reads what it is handed as `previous`.
 */
const NO_ENTRIES: readonly RecordEntry[] = Object.freeze([]);

/**
 * The regions a level had before, when it had none. Shared, and never written: the only write to the
 * index is in the walk over `previous`, which is empty whenever this is the one used — so a first
 * render makes no `Map`. Measured in Chrome, creating 1,000 rows of five components: `new Map` was
 * 259 B allocated per component, most of it one of these per level for nothing.
 */
const NO_REGIONS: Map<unknown, ListRegion | ComponentRegion> = new Map();

/**
 * A region this pass no longer asks for, taken down.
 *
 * The nodes go to `unclaimed` to be unmounted, but the instance and the list engine are reachable only
 * from here: the region entry itself is about to be dropped. `disposeRegions` takes the entry rather
 * than its children, so a component region's own `@destroyed` runs.
 */
/**
 * A component's render reconciled as a level of its own — see `atTopLevel`. From a drain, which is every
 * render today, the context is already the top level, and the reconcile runs directly: written as
 * `atTopLevel(() => …)` here, the arrow made its caller keep its variables in a context, and the arrow
 * itself, on every component built and every render. Measured in Chrome, creating 1,000 rows of five
 * components: `buildComponent` allocated 187 B per component.
 */
function reconcileAtTopLevel(
  children: unknown[],
  previous: readonly RecordEntry[],
  component: BaseComponent,
  parent: ChildNode,
  unclaimed: (EnhancedChildNode | DONE)[],
): ReturnType<typeof reconcileEntries> {
  if (isAtTopLevel()) return reconcileEntries(children, previous, undefined, component, parent, unclaimed);
  return reconcileFromInsideALevel(children, previous, component, parent, unclaimed);
}

/** `reconcileAtTopLevel`'s other case, in a function of its own so the closure stays here. */
function reconcileFromInsideALevel(
  children: unknown[],
  previous: readonly RecordEntry[],
  component: BaseComponent,
  parent: ChildNode,
  unclaimed: (EnhancedChildNode | DONE)[],
): ReturnType<typeof reconcileEntries> {
  return atTopLevel(() => reconcileEntries(children, previous, undefined, component, parent, unclaimed));
}

/**
 * A built component's `@mounted` methods, queued for once its nodes are in the document.
 *
 * In a function of its own, called only when there is one: written in `buildComponent`, the arrow each
 * queues made that function keep its variables in a context on every component built — with a
 * `@mounted` or without, and most have none.
 */
function queueMounts(component: BaseComponent, runtime: Runtime, skipEnv: "client" | "server"): void {
  const componentRuntime = component[COMPONENT_RUNTIME];
  for (const mount of runtime.lifecycles.mounts) {
    if (mount.env !== skipEnv) queuePostCommit(component, () => mount.cb(componentRuntime.env));
  }
}

/** DEV only: the unpersisted-state lint, queued after the mounts — in a function of its own, like `queueMounts`. */
function queueLint(component: BaseComponent, before: NonNullable<ReturnType<typeof snapshotOwnProps>>): void {
  queuePostCommit(component, () => lintUnpersistedState(component, before));
}

function retireRegion(region: ListRegion | ComponentRegion, unclaimed: (EnhancedChildNode | DONE)[]): void {
  collectRegionNodes(region, unclaimed);
  disposeRegions([region]);
}

export function reconcileEntries(
  children: unknown[],
  previous: readonly RecordEntry[],
  clean: boolean[] | undefined,
  placeholderComponent: MaybeComponent,
  parent: ChildNode,
  unclaimed: (EnhancedChildNode | DONE)[],
  /**
   * Where an item's invalidation reports, when it is not the owner's next render
   * that will pick it up.
   *
   * A list in a render slot is rebuilt by the render that produced it, so asking
   * the owner to re-render is the whole answer. A list in a `ChildrenRegion` is
   * not: the children were built by a hook's props factory, which is cached on
   * the signals IT read — an item reading something deeper leaves that cache
   * clean, so the callback never reruns and nothing would reconcile. The region
   * supplies a host that refreshes the region itself.
   */
  listHost?: ListHost,
  /**
   * Per child, the list row it is — present when `children` are a list's rows. While a row is being
   * reconciled it is `enclosingRow.current`, so a list met anywhere inside it knows which row it is in.
   */
  rows?: readonly unknown[],
): { entries: RecordEntry[]; changed: boolean; born?: (ListRegion | ComponentRegion)[] } {
  /**
   * A level with no previous record is being BUILT: there is nothing to claim, look up by key or keep in
   * place, so it gets no pool and no key index — each child is built and recorded in order (see the plain
   * child below). Measured on main, creating 1,000 rows of five components: 7,001 of the 7,004 levels were
   * first builds, and each made a pool, a key index and a slot search over an empty pool.
   */
  const building = previous.length === 0;
  const cloneChildren: (EnhancedChildNode | DONE)[] = building ? (NO_POOL as (EnhancedChildNode | DONE)[]) : [];
  // Looked up by owner, never by position: a region keeps its nodes even when it
  // moves among its siblings.
  const previousRegions = previous.length === 0 ? NO_REGIONS : new Map<unknown, ListRegion | ComponentRegion>();
  /**
   * The regions of an owner two siblings answer, past the first: a component's owner is its `key` when the parent
   * wrote one, so `<Row key="a" /><Row key="a" />` gives two. That is the data's fault, and `RMD002` says so — but
   * the page keeps both: the first child with the owner takes the first region, each later one the next, in order,
   * as nodes of a key two answer do. One that no child takes is retired with the rest. Made by the first owner
   * two regions answer.
   */
  let waitingRegions: Map<unknown, Waiting> | undefined;
  /** The engines of lists that became groups in their slot this pass — released with `retire`, below. */
  let retiredEngines: NonNullable<ListRegion["engine"]>[] | undefined;

  /**
   * Components this pass BUILT, so a throw can take them back down.
   *
   * A pass that throws never returns its entries, so everything new in them is unreachable: no
   * record points at it, and `disposeRegions` only ever walks a record. Their `@created` has already
   * run and their queued `@mounted` and effects still would, so they arm timers and subscribe to
   * signals and then leak for the life of the page. Measured on a component built before a list
   * whose mapper threw: its `@interval` fired 8 times while the page showed a fallback, `@destroyed`
   * never ran, and it went on ticking after the whole root was unmounted.
   *
   * Only the ones whose INSTANCE is new — an adopted region is still in the caller's old record,
   * which stands unchanged when the pass throws, and tearing that down would kill a live component
   * the page is still showing. `undefined` until something is built, so an ordinary render that
   * claims everything allocates nothing.
   */
  let born: (ListRegion | ComponentRegion)[] | undefined;

  for (const entry of previous) {
    if (!isRegion(entry)) {
      cloneChildren.push(entry);
      continue;
    }
    if (!previousRegions.has(entry.owner)) previousRegions.set(entry.owner, entry);
    else {
      waitingRegions ??= new Map();
      let waiting = waitingRegions.get(entry.owner);
      if (waiting === undefined) {
        waiting = { list: [], head: 0, written: new Map() };
        waitingRegions.set(entry.owner, waiting);
      }
      const from = (entry as WrittenFrom)[WRITTEN_FROM];
      if (from !== undefined) waiting.written.set(from, waiting.list.length);
      waiting.list.push(entry);
    }
  }

  /**
   * `cloneChildren` is the pool to claim from, and it GROWS as the loop runs: `claimOrMount`
   * appends every node it mounts. So its length is not "how many nodes were here before" at any
   * point after the first claim, and anything that wanted that number would have to read it up
   * here — which nothing does. It is written down because the shape invites the mistake: the
   * variable this note used to sit above was such a count, and it was gone before this line was
   * ever committed while the note stayed behind describing it.
   */
  const keyIndex: KeyIndex = building
    ? NO_KEY_INDEX
    : { map: null, shared: false, written: null, source: cloneChildren, firstFree: 0 };

  /**
   * As long as the children, from the start — a level never holds more entries than it has children
   * — filled through `count` and cut to it at the end. Built with `push` from `[]`, a short array
   * reserved 17 slots on its first push, and this one is KEPT: it is the region's record and the
   * element's. Measured in Chrome after creating 1,000 rows of five components: the regions' records
   * held 38,196 slots for 6,007 entries.
   */
  const entries: RecordEntry[] = new Array(children.length);
  let count = 0;
  let changed = false;
  let plainIndex = 0;

  /**
   * The level's list context — `rows` when its children are a list's rows, `listHost` when they are a
   * region's — set and put back here, in the body, rather than through `inLevel` and a callback: a
   * function written inside this one is a closure, and V8 then keeps this call's variables in a
   * context object made on every call. Measured in Chrome, creating 1,000 rows of five components:
   * `reconcileEntries` allocated 428 B per component, the inner walk and its context among them.
   */
  const leveled = rows !== undefined || listHost !== undefined;
  const outerRow = enclosingRow.current;
  const outerHost = enclosingHost.current;
  if (leveled) enclosingHost.current = listHost ?? outerHost;

  try {
    try {
      for (let i = 0; i < children.length; i++) {
        const rawVchild = children[i];
        if (rows !== undefined) enclosingRow.current = rows[i] as RowScope | undefined;

        if (isListNode(rawVchild)) {
          const found = takeRegion(previousRegions, waitingRegions, rawVchild.owner, undefined);
          // A list's owner and a component's owner are minted differently and cannot collide, so this
          // narrowing never actually discards a region — it is what tells the two kinds apart in types.
          const before = found !== undefined && !isComponentRegion(found) ? found : undefined;

          // A `list()` descriptor has not run its mapper yet. This is the moment to:
          // the previous region is in hand, and with it the engine holding the
          // rows by item, the per-item scopes and the whole-list skip.
          let listNode = rawVchild;
          /**
           * Only a `list()` has an engine. A GROUP — an array among the children — has none, and must
           * not take the one a `list()` left in this slot: the two share an owner, so a list that became
           * a group found the list's region, and with its engine the skip below trusted a node the engine
           * never built. Measured: `<Panel>{open ? list(a, …) : [<b />, list(prices, …)]}</Panel>`, and
           * the prices stayed old. The list's engine is let go of once the group is in its place —
           * below — or it stays subscribed to whatever its rows read.
           */
          let engine: ListRegion["engine"];

          if (isLazyList(rawVchild)) {
            engine = before?.engine;
            const materialized = buildLazyList(
              rawVchild as unknown as LazyListNode,
              engine as ListEngine<unknown> | undefined,
              enclosingHost.current ?? listHostFor(placeholderComponent),
            );
            listNode = materialized.node as typeof rawVchild;
            engine = materialized.engine;
          }

          /**
           * The engine handed back last pass's node: nothing in this list changed, so the region is kept
           * whole, without looking at a row. Unrelated state over 10 000 rows walks none of them.
           *
           * Safe because "nothing changed" includes what is INSIDE the rows. A list in a row marks every
           * row above it when one of its own rows is invalidated, and that makes the outer engine build
           * a new node instead of handing this one back — see `markRowsAbove` in `helpers/listEngine.ts`.
           * Without it this skip left a list inside a row stale; `AListInsideARow.test.tsx` and
           * `ListCallbackIdentity.test.tsx` ("BOTH stable") are the cases.
           *
           * For a node an ENGINE built, or a GROUP — an array of children — that holds no `list()`
           * anywhere inside it (`holdsARegion`; a component row does not count, it renders itself). A group is built once by `h` and kept in the vnode around it,
           * so a row reused from last pass hands back the same group while a list inside it has changed:
           * `<li>{[<b />, list(…)]}</li>` kept its old prices, and so would `[<div>{list(…)}</div>]`.
           * One with nothing below it that changes on its own is the same markup when it is the same
           * object, and is kept whole: `<ul>{this.props.children}</ul>` over 1000 rows diffs none of them.
           */
          if (
            before !== undefined &&
            before.source === listNode &&
            (engine !== undefined || !holdsARegion(listNode.vnodes))
          ) {
            entries[count++] = before;
            if (previous[count - 1] !== before) changed = true;
            continue;
          }

          const inner = reconcileEntries(
            listNode.vnodes,
            before?.entries ?? NO_ENTRIES,
            listNode.clean,
            placeholderComponent,
            parent,
            unclaimed,
            listHost,
            listNode.rows,
          );

          /**
           * What the recursion built belongs to THIS pass's undo list.
           *
           * The nested call keeps its own `born`, and it is discarded when the call returns — so a
           * throw LATER in this level (the next list's mapper, which nothing wraps) tore nothing down
           * and rethrew, and no record ever pointed at the components the list had just built.
           * Measured on `[list([1], () => <Early/>), list([2], () => { throw })]`: `Early`'s
           * `@created` had run, its `@interval` went on firing under the fallback, and its
           * `@destroyed` never ran.
           *
           * A list this pass CREATED is added whole, which is also what releases its engine — an
           * engine nothing holds keeps every item subscribed to whatever it read. An ADOPTED list is
           * not: it is still in the caller's record, and the rows it built come through `inner.born`.
           */

          // Released with everything else this level retires, at its end: a pass that throws before
          // then leaves the list in the record it came from, and its rows must still hear their signals.
          if (engine === undefined && before?.engine !== undefined) (retiredEngines ??= []).push(before.engine);

          if (inner.born !== undefined) (born ??= []).push(...inner.born);

          const region: ListRegion = {
            owner: listNode.owner,
            entries: inner.entries,
            source: listNode,
            engine,
          };

          if (before === undefined) (born ??= []).push(region);

          entries[count++] = region;
          // Changed only when something in it is: a new region, a different one in this slot, or rows
          // inside that moved, came or went. A group reused whole — markup settled to last pass's object
          // — moved nothing, and the parent need not be flattened and reordered for it.
          if (before === undefined || inner.changed || previous[count - 1] !== before) changed = true;
          continue;
        }

        /**
         * A COMPONENT is a region, so it never reaches `claimOrMount` and never takes a slot from the
         * node pool. It is looked up by its own identity instead — see `componentRegionOwner`.
         *
         * Ahead of the clean check on purpose: `claimByKey` looks for a NODE in the pool, and a
         * component has none there. A clean component is one whose vnode is the very object from last
         * render, so its props cannot have changed either and adopting the region is the whole job.
         */
        if (isVNode(rawVchild) && rawVchild.type === COMPONENT_TYPE) {
          const owner = componentRegionOwner(rawVchild, i);
          const found = takeRegion(
            previousRegions,
            waitingRegions,
            owner,
            clean !== undefined && clean[i] === true ? rawVchild : undefined,
            rawVchild.name,
            children,
            i,
            clean,
          );
          const before = found !== undefined && isComponentRegion(found) ? found : undefined;

          let region: ComponentRegion;
          if (
            clean !== undefined &&
            clean[i] === true &&
            before !== undefined &&
            before.definition === rawVchild.name &&
            // Written from this very vnode, as the diff and hydration both mark a row's region. One of a key two rows
            // answer, written from the other's, is reconciled as a changed row is.
            (before as WrittenFrom)[WRITTEN_FROM] === rawVchild
          ) {
            before.parent = parent;
            region = before;
          } else {
            try {
              region = reconcileComponentEntry(rawVchild, owner, before, placeholderComponent, parent, unclaimed);
            } catch (e) {
              /**
               * The same door a plain child's build goes through, and it has to be here now.
               *
               * `buildDetachedNode` wraps every node it builds, so a throwing render used to reach
               * `errorHandler` — which walks up to an `ErrorBoundary` — simply by being built there. A
               * component is built on this path instead, and without this the throw went straight out of
               * the drain: measured as every `ErrorBoundary` test failing with the child's own error.
               *
               * The child is dropped from this render, exactly as a failed node is. What was there
               * before it is torn down by hand, because it has already been taken out of
               * `previousRegions` and nothing downstream would find it again.
               */
              if (before !== undefined) {
                collectRegionNodes(before, unclaimed);
                disposeRegions([before]);
                changed = true;
              }
              errorHandler(e, placeholderComponent);
              continue;
            }
          }

          if (region !== before) (born ??= []).push(region);
          // A `list()` row's, as its node is: what `takeRegion` finds it by on a pass where the row is clean.
          if (clean !== undefined && clean.length !== 0) (region as WrittenFrom)[WRITTEN_FROM] = rawVchild;

          entries[count++] = region;
          if (previous[count - 1] !== region) changed = true;
          continue;
        }

        // Clean item: same vnode object, and nothing it read has changed. Its DOM
        // subtree is therefore still correct, so it is claimed by key and left
        // alone — no attribute pass, no recursion, no work proportional to its size.
        if (clean !== undefined && clean[i] === true) {
          const claimedNode = claimByKey(rawVchild as VNode, cloneChildren, keyIndex, plainIndex);
          if (claimedNode !== undefined) {
            // `claimByKey` only ever answers for a KEYED item, so this clears rather than records.
            stampSlot(claimedNode, i, true);
            entries[count++] = claimedNode;
            if (previous[count - 1] !== claimedNode) changed = true;
            plainIndex++;
            continue;
          }
          // No node to reuse (first render, or it was unmounted): build it normally.
        }

        const vchild = filterVirtualChild(rawVchild);
        if (vchild === undefined) continue;

        // Built, as `claimOrMount` builds a child it finds no node for — on a first build there is none to find.
        const placed = building
          ? buildInSlot(vchild, i, placeholderComponent, parent)
          : claimOrMount(vchild, plainIndex++, i, placeholderComponent, parent, cloneChildren, keyIndex);
        if (placed) {
          // A `list()` row's: what `claimByKey` finds it by on a pass where the row is clean. An array written
          // in place has no rows to call clean (`clean` is empty), and its nodes are not marked.
          if (clean !== undefined && clean.length !== 0) (placed as WrittenFrom)[WRITTEN_FROM] = rawVchild;
          entries[count++] = placed as EnhancedChildNode;
          if (previous[count - 1] !== placed) changed = true;
        }
      }
    } finally {
      if (leveled) {
        enclosingRow.current = outerRow;
        enclosingHost.current = outerHost;
      }
    }
  } catch (e) {
    /**
     * The pass is over and its entries are going nowhere, so what it BUILT has to come back down
     * here — see `born`. Everything else it touched is still described by the record the caller
     * keeps, which this throw leaves exactly as it was.
     */
    if (born !== undefined) {
      const orphans: (EnhancedChildNode | DONE)[] = [];
      for (const region of born) collectRegionNodes(region, orphans);
      unmountChildrenNodes(orphans, false);
      disposeRegions(born);
    }
    throw e;
  }

  for (const region of previousRegions.values()) {
    retireRegion(region, unclaimed);
    changed = true;
  }
  if (waitingRegions !== undefined) {
    for (const waiting of waitingRegions.values()) {
      for (const region of waiting.list) {
        if (region === undefined) continue;
        retireRegion(region, unclaimed);
        changed = true;
      }
    }
  }
  if (retiredEngines !== undefined) for (const engine of retiredEngines) engine.dispose();
  for (const leftover of cloneChildren) {
    if (leftover !== DONE) unclaimed.push(leftover);
  }
  if (count !== entries.length) entries.length = count;
  if (previous.length !== entries.length) changed = true;

  return { entries, changed, born };
}

type WrittenFrom = { [WRITTEN_FROM]?: unknown };

type Region = ListRegion | ComponentRegion;

/**
 * The regions of one owner waiting behind the first, in order. A region taken is `undefined`, and `head` moves past
 * the taken ones at the front, so a take costs about one step however many regions share the owner.
 */
interface Waiting {
  list: (Region | undefined)[];
  head: number;
  /** The position of each region a vnode was written into: a clean row finds its own in one step. */
  written: Map<unknown, number>;
  /** Where the search for each component goes on from, past the regions taken and those of other components. */
  byDefinition?: Map<unknown, number>;
  /** The same for a spare region: past those taken, those of other components, and those a later unchanged child owns. */
  spareHeads?: Map<unknown, number>;
}

/** Takes the waiting region at `k`. */
function takeWaiting(waiting: Waiting, k: number): Region {
  const region = waiting.list[k] as Region;
  waiting.list[k] = undefined;
  return region;
}

/** The position of the first waiting region `matches`, moving the head past the taken ones; `-1` for none. */
function findWaiting(waiting: Waiting, matches: (region: Region) => boolean): number {
  const list = waiting.list;
  let k = waiting.head;
  while (k < list.length && list[k] === undefined) k++;
  waiting.head = k;
  for (; k < list.length; k++) {
    const region = list[k];
    if (region !== undefined && matches(region)) return k;
  }
  return -1;
}

/** Whether `region` holds an instance of the component `definition`. */
function holds(region: Region, definition: unknown): boolean {
  return isComponentRegion(region) && region.definition === definition;
}

/**
 * The region of `owner` a child takes, and the next of that owner waiting, if any, takes its place. A clean row's
 * child — `vnode` — takes the region it was written from, wherever it waits: the row is the same, and so is its
 * component. Any other child of a component — `definition` — takes the first region holding that component: a
 * region of another component under the same owner is no earlier claim on it. See `waitingRegions` in
 * `reconcileEntries`.
 */
function takeRegion(
  regions: Map<unknown, Region>,
  waitingRegions: Map<unknown, Waiting> | undefined,
  owner: unknown,
  vnode: unknown,
  definition?: unknown,
  children?: readonly unknown[],
  index?: number,
  clean?: readonly boolean[],
): Region | undefined {
  const found = regions.get(owner);
  if (found === undefined) return undefined;
  const waiting = waitingRegions?.get(owner);
  // What is left of this owner's regions and children, once a component changed at its key: this child is placed.
  let plan = definition === undefined ? undefined : (regions as RegionsWithPlans)[PLANS]?.get(owner);
  if (plan !== undefined) less(plan.later, definition);
  let taken: Region | undefined;
  if (waiting !== undefined && vnode !== undefined && (found as WrittenFrom)[WRITTEN_FROM] !== vnode) {
    const k = waiting.written.get(vnode);
    if (k !== undefined && waiting.list[k] !== undefined) taken = takeWaiting(waiting, k);
  }
  if (taken === undefined && definition !== undefined && !holds(found, definition)) {
    const k = waiting === undefined ? -1 : findOfDefinition(waiting, definition);
    if (k !== -1) taken = takeWaiting(waiting as Waiting, k);
    else {
      // None of the owner's regions holds this component. A region more than the later children of its own
      // component want is replaced by this child — destroyed before it is created, the order a page that changes at
      // its key relies on — the first such, in order. With none to spare, this child is built.
      plan ??= newPlan(regions, owner, found, waiting, children, (index as number) + 1, clean);
      const pick = spare(plan, found, waiting);
      if (pick === undefined) return undefined;
      if (pick !== -1) taken = takeWaiting(waiting as Waiting, pick);
    }
  }
  if (taken === undefined) {
    taken = found;
    if (waiting === undefined) regions.delete(owner);
    else {
      const k = findWaiting(waiting, isAny);
      if (k !== -1) regions.set(owner, takeWaiting(waiting, k));
      else regions.delete(owner);
    }
  }
  if (plan !== undefined) less(plan.regions, definitionOf(taken));
  return taken;
}

/**
 * The position of the first waiting region holding `definition`, or `-1`. The search for a component goes on from
 * where the last one for it stopped: a region before that is taken or holds another component, for the whole pass.
 */
function findOfDefinition(waiting: Waiting, definition: unknown): number {
  const heads = (waiting.byDefinition ??= new Map());
  const list = waiting.list;
  let k = Math.max(heads.get(definition) ?? 0, waiting.head);
  while (k < list.length && !(list[k] !== undefined && holds(list[k] as Region, definition))) k++;
  heads.set(definition, k);
  return k < list.length ? k : -1;
}

/** A region's component, or none for a list's region. */
function definitionOf(region: Region): unknown {
  return isComponentRegion(region) ? region.definition : undefined;
}

/**
 * For each keyed owner of a level's children, each component child under it and its position: made once per
 * children array, the first time a component changes at its key there — a level where none does never makes it.
 */
const childOwners = new WeakMap<readonly unknown[], Map<unknown, { definition: unknown; at: number }[]>>();

/**
 * What is left, for one owner, of its regions and of its children not yet placed — by component. Made the first
 * time a component changes at the owner's key in a pass, kept up as each later child is placed and each region
 * taken, so every step after is a count, not a search.
 */
interface Plan {
  regions: Map<unknown, number>;
  later: Map<unknown, number>;
  /** The vnodes of the later children that did not change: the region each was written from is its own, never spare. */
  kept: Set<unknown>;
}

/**
 * The plans of one pass, by owner, kept on that pass's map of regions — read for every component child, and almost
 * never there: a property a map does not have costs what reading nothing does, a WeakMap lookup about 7 ns a child
 * (measured, node 24: 37 us against 1.5 us for 5,000 children).
 */
const PLANS = Symbol("plans");
type RegionsWithPlans = Map<unknown, Region> & { [PLANS]?: Map<unknown, Plan> };

function less(counts: Map<unknown, number>, definition: unknown): void {
  const count = counts.get(definition);
  if (count !== undefined) counts.set(definition, count - 1);
}

function newPlan(
  regions: Map<unknown, Region>,
  owner: unknown,
  found: Region,
  waiting: Waiting | undefined,
  children: readonly unknown[] | undefined,
  from: number,
  clean: readonly boolean[] | undefined,
): Plan {
  const plan: Plan = { regions: new Map(), later: new Map(), kept: new Set() };
  const more = (counts: Map<unknown, number>, definition: unknown) =>
    counts.set(definition, (counts.get(definition) ?? 0) + 1);
  more(plan.regions, definitionOf(found));
  if (waiting !== undefined) {
    for (let k = waiting.head; k < waiting.list.length; k++) {
      const region = waiting.list[k];
      if (region !== undefined) more(plan.regions, definitionOf(region));
    }
  }
  for (const entry of children === undefined ? [] : ownedChildren(children, owner)) {
    if (entry.at < from) continue;
    more(plan.later, entry.definition);
    if (clean?.[entry.at] === true) plan.kept.add((children as readonly unknown[])[entry.at]);
  }
  ((regions as RegionsWithPlans)[PLANS] ??= new Map()).set(owner, plan);
  return plan;
}

/**
 * The region a child of no region's component replaces: the first, in order, of a component with more regions left
 * than later children want — `-1` for `found`, else its place among the waiting; `undefined` when none is spare.
 */
function spare(plan: Plan, found: Region, waiting: Waiting | undefined): number | undefined {
  let pick: number | undefined;
  for (const [definition, count] of plan.regions) {
    if (count <= (plan.later.get(definition) ?? 0)) continue;
    if (definitionOf(found) === definition && !plan.kept.has((found as WrittenFrom)[WRITTEN_FROM])) return -1;
    if (waiting === undefined) continue;
    const k = findSpareOfDefinition(waiting, definition, plan.kept);
    if (k !== -1 && (pick === undefined || k < pick)) pick = k;
  }
  return pick;
}

/**
 * The first waiting region of `definition` no later unchanged child was written into. A region passed over stays
 * so for the pass — taken, or another child's own — so the search for a component goes on from where it stopped.
 */
function findSpareOfDefinition(waiting: Waiting, definition: unknown, kept: Set<unknown>): number {
  const heads = (waiting.spareHeads ??= new Map());
  const list = waiting.list;
  let k = Math.max(heads.get(definition) ?? 0, waiting.head);
  for (; k < list.length; k++) {
    const region = list[k];
    if (region !== undefined && holds(region, definition) && !kept.has((region as WrittenFrom)[WRITTEN_FROM])) break;
  }
  heads.set(definition, k);
  return k < list.length ? k : -1;
}

/** The component children under `owner`, with their positions — keyed children only: an unkeyed child's owner is its slot. */
function ownedChildren(children: readonly unknown[], owner: unknown): readonly { definition: unknown; at: number }[] {
  let owners = childOwners.get(children);
  if (owners === undefined) {
    owners = new Map();
    for (let j = 0; j < children.length; j++) {
      const child = children[j];
      if (!isVNode(child) || child.type !== COMPONENT_TYPE || child.attributes?.key == null) continue;
      const at = componentRegionOwner(child as VNodeComponent, j);
      const list = owners.get(at);
      const entry = { definition: child.name, at: j };
      if (list === undefined) owners.set(at, [entry]);
      else list.push(entry);
    }
    childOwners.set(children, owners);
  }
  return owners.get(owner) ?? [];
}

/** Any waiting region: the next in order. */
function isAny(): boolean {
  return true;
}

/**
 * Claims the node a clean item already owns, without diffing into it.
 *
 * Asked first where the item stood, as `claimOrMount` asks: a clean item is one whose row did not change, and
 * in a pass over a new array — every tenth row replaced, the rest the same objects — the rows that did not change
 * did not move either. Only an item that moved builds the index of keys. Measured on main, updating every tenth
 * of 1,000 rows: the 900 clean rows were each found through that index, 2.7 ms of a 14 ms update.
 *
 * Either way the node is the item's only when it was written from the item's vnode. A node the key points at
 * that was written from another row's is left for that row, and this one is placed as a changed one is.
 */
function claimByKey(
  vnode: VNode,
  cloneChildren: (EnhancedChildNode | DONE)[],
  keyIndex: KeyIndex,
  preferredIndex: number,
): EnhancedChildNode | undefined {
  const key = vnode.attributes?.key;
  if (key == null) return undefined;

  if (preferredIndex < cloneChildren.length) {
    const candidate = cloneChildren[preferredIndex];
    if (candidate !== DONE && (candidate as WrittenFrom)[WRITTEN_FROM] === vnode) {
      // A later lookup of a taken slot finds `DONE`; the places of a key two answer are kept in order.
      if (keyIndex.map !== null) takeSlot(keyIndex.map, String(key), preferredIndex);
      cloneChildren[preferredIndex] = DONE;
      return candidate;
    }
  }

  const asString = String(key);
  const map = keyIndexOf(keyIndex);
  const at = map.get(asString);
  if (at === undefined) return undefined;

  // Of a key two rows answer (RMD002), the node this row's own vnode was written into — wherever it stands among
  // them: the row is the same, and its node with it.
  let index = -1;
  if (typeof at === "number") {
    if ((cloneChildren[at] as WrittenFrom)[WRITTEN_FROM] === vnode) index = at;
  } else {
    const k = keyIndex.written?.get(vnode);
    if (k !== undefined && freeAt(at, k, cloneChildren)) index = at.slots[k];
  }
  if (index === -1) return undefined;

  const node = cloneChildren[index] as EnhancedChildNode;
  takeSlot(map, asString, index);
  cloneChildren[index] = DONE;
  return node;
}

/**
 * The first node a record holds, without flattening the rest of it.
 *
 * For the callers that want "somewhere to point at" — a devtools highlight, the connectedness check
 * behind RMD016 — where building the whole list to read `[0]` is the wrong shape.
 */
export function firstNodeOf(entries: RecordEntry[]): ChildNode | undefined {
  for (const entry of entries) {
    if (!isRegion(entry)) return entry;
    const inner = firstNodeOf(entry.entries);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/**
 * Tells every region under `entries` which DOM parent it is in now, at any depth.
 *
 * A `ComponentRegion` carries its parent because a self-render has no one above it to be told the
 * answer by — see `refreshComponentRegion`. The diff refreshes that field on the regions it VISITS,
 * and a nested one is not visited unless its own props changed, so a block that MOVES has to say so
 * itself: a component that renders a component puts one region inside another with no element
 * between them, and a target change does not touch either one's props.
 *
 * Measured: after a portal moved from one target to another, the inner region still held the old
 * element, and its next self-render called `insertBefore` on a parent the nodes had left —
 * `NotFoundError: The child can not be found in the parent`.
 */
export function reparentRegions(entries: RecordEntry[], parent: ChildNode): void {
  for (const entry of entries) {
    if (!isRegion(entry)) continue;
    if (isComponentRegion(entry)) entry.parent = parent;
    reparentRegions(entry.entries, parent);
  }
}

export function flattenEntries(entries: RecordEntry[], out: ChildNode[]): void {
  for (const entry of entries) {
    if (isRegion(entry)) flattenEntries(entry.entries, out);
    else out.push(entry);
  }
}

function collectRegionNodes(region: ListRegion | ComponentRegion, out: (EnhancedChildNode | DONE)[]): void {
  for (const entry of region.entries) {
    if (isRegion(entry)) collectRegionNodes(entry, out);
    else out.push(entry);
  }
}

/**
 * Aligns the DOM child order with the order the vnode list asked for, moving as
 * few nodes as possible.
 *
 * The naive backwards walk ("move whenever `nextSibling` is not the node placed
 * after me") cascades: a child this render built arrives uninserted and is placed at the END, so
 * inserting
 * one row near the front made every node between the insertion point and the end
 * look misplaced, and each got its own `insertBefore`. Measured at 10000 items:
 * 38.9s for an insert at index 0, 20.5s at the middle — while the mapper and the
 * diff walk together cost ~80ms.
 *
 * Instead: take the longest run of nodes that are already in relative order and
 * leave them alone; move only the rest. One insertion then costs exactly one
 * move, whatever the list length.
 *
 * ## Scoped to a block — `anchor` and `previousOrder`
 *
 * A `ChildrenRegion` owns a contiguous RUN of children inside a parent it shares
 * (a portal's target holds the shell's own content and every other portal's).
 * Both defaults above are wrong for it: `reference = null` appends past the end
 * of the target rather than the end of the block, and a walk over
 * `parent.childNodes` reads nodes the region does not own.
 *
 * So a region passes its trailing `anchor` — insertions land before it, inside
 * the block — and the order it flattened LAST pass, from which the positions are
 * read directly. That is not merely a way around the parent walk, it is cheaper
 * than one: the region's nodes are contiguous and nothing else moves them, so the
 * previous flat order IS their DOM order, and a portal into `document.body` skips
 * walking every child of the body.
 */
export function reorderChildren(
  parent: ChildNode,
  orderedNodes: ChildNode[],
  anchor: ChildNode | null = null,
  previousOrder?: readonly ChildNode[],
): void {
  const length = orderedNodes.length;
  if (length === 0) return;

  // Fast path, no allocation: the DOM already reads exactly like the target.
  // This is the common render — a state change that moves nothing.
  if (previousOrder !== undefined) {
    // Element-wise equality is the whole check for a block: every node was
    // reused (a fresh one cannot appear in the previous order) and none moved,
    // so the DOM is already right.
    if (previousOrder.length === length) {
      let same = true;
      for (let n = 0; n < length; n++) {
        if (previousOrder[n] !== orderedNodes[n]) {
          same = false;
          break;
        }
      }
      if (same) return;
    }
  } else {
    let cursor = parent.firstChild;
    let i = 0;
    while (cursor !== null && i < length && cursor === orderedNodes[i]) {
      cursor = cursor.nextSibling;
      i++;
    }
    if (i === length && cursor === null) return;
  }

  /**
   * Every node is new: the run had nothing in it before — a block's previous order is empty, or an
   * element has no children yet — and no node coming in is attached anywhere. Nothing is in order to
   * keep and nothing can hold focus, so each goes in, in order, and no map of positions is made: the
   * first render of every element and every component lands here.
   *
   * "Attached nowhere" is checked rather than assumed. An empty parent is not proof of it: code outside
   * the framework can hold a node the framework owns somewhere else — a hand-made portal, a drag library
   * — and bringing it back focused must keep its focus, which the walk below does. Measured: skipped on
   * an empty parent alone, such an input came back unfocused.
   */
  if (previousOrder !== undefined ? previousOrder.length === 0 : parent.firstChild === null) {
    let attached = false;
    for (let n = 0; n < length; n++) {
      if (orderedNodes[n].parentNode !== null) {
        attached = true;
        break;
      }
    }
    if (!attached) {
      const reference = anchor ?? firstHostedBlock(parent);
      for (let n = 0; n < length; n++) parent.insertBefore(orderedNodes[n], reference);
      return;
    }
  }

  // Current position of every child, so "already in relative order" is decidable.
  const positions = new Map<ChildNode, number>();
  let index = 0;
  if (previousOrder !== undefined) {
    for (const node of previousOrder) positions.set(node, index++);
  } else {
    for (let node = parent.firstChild; node !== null; node = node.nextSibling) {
      positions.set(node, index++);
    }
  }

  // A node with no position is one this render just built: the children diff
  // hands them over uninserted on purpose, so that the nodes this render drops
  // are unmounted first. It used to be an unexpected case that bailed to the
  // naive walk; now it is the normal way a new child arrives.
  const current: number[] = new Array(length);
  let fresh = 0;
  for (let n = 0; n < length; n++) {
    const position = positions.get(orderedNodes[n]);
    if (position === undefined) {
      current[n] = NOT_PLACED;
      fresh++;
    } else {
      current[n] = position;
    }
  }

  const keep = keptInOrder(current, fresh);
  /**
   * Where an insertion lands when nothing of this run follows it.
   *
   * A region is given its trailing anchor. An ELEMENT is given nothing, and `null` means the end of
   * the PARENT — which is the end of its own children only while the parent holds nothing else. An
   * element may host a `ChildrenRegion`'s block, and then the end of the parent is past the block:
   * a freshly built child was appended there, leaving the guest sitting in the middle of the host's
   * own run until some later render moved a node across it and healed it by accident.
   *
   * The first hosted block's opening anchor is the answer, because a block is APPENDED into its
   * target (`ChildrenRegion.place`) and so sits after the host's own children. It is also the same
   * node the host's claim pool skips to, which is what keeps the two passes agreeing about which
   * nodes are whose.
   */
  const reference: ChildNode | null = anchor ?? firstHostedBlock(parent);

  /**
   * Whoever the reader was typing in, if this parent holds them.
   *
   * Moving a node is REMOVING and re-inserting it, and a removed node loses focus — the platform's
   * doing, and the same in plain JavaScript. So a list that reorders while somebody types in one of
   * its rows leaves them typing into nothing: measured, the text, the caret and the row's `@state`
   * all survive and only the focus is gone, which is the one loss with no sign on the page.
   *
   * Read ONCE, here, and only on a walk that is going to move something — everything above this line
   * either returned already (the DOM matched) or is arithmetic.
   *
   * There is no check that the element belongs to THIS parent, and it would be dead weight: the walk
   * moves only nodes inside `parent`, so it cannot blur anything outside it, and the "did it actually
   * lose focus" test below already answers for every element it could not have touched. A
   * `parent.contains` beside it would also be the dearer of the two — a walk up the tree in front of
   * a property read.
   *
   * Restored below rather than by an app, because an app cannot see this happen: nothing in a render
   * says which of its rows the platform is about to blur.
   */
  const focused = document.activeElement;
  const keepFocus = focused !== null && focused !== document.body;

  /**
   * Walked FIRST to LAST, each node that goes in placed before the next one that stays: the nodes
   * arrive in the order a parser puts them. A parent that answers to arrival order reads them as the
   * page does — a `<select>` chooses the first option put in while none is chosen, and two radios of
   * one group carrying `checked` leave the later one checked. Walked last-first, a select whose options arrived showed its LAST one (measured in
   * Chromium), where the served page shows the first. One insertion per node either way.
   */
  let next = 0;
  for (let n = 0; n < length; n++) {
    if (next < keep.length && keep[next] === n) {
      // Already in relative order: leave it, and let it anchor the ones before it.
      next++;
    } else {
      parent.insertBefore(orderedNodes[n], next < keep.length ? orderedNodes[keep[next]] : reference);
    }
  }

  /**
   * Only if it actually LOST the focus, which is not the same as having been moved.
   *
   * A node that stayed put keeps it, and so does one whose ancestor moved without it being detached
   * on the way. Asking the document is cheaper than working out which of those happened, and it is
   * the question that matters: giving focus back to something that never lost it would fire a second
   * `focus` event for nothing.
   */
  if (keepFocus && document.activeElement !== focused) {
    (focused as HTMLElement).focus?.();
  }
}

/**
 * The opening anchor of the first block this element merely HOSTS, or `null`.
 *
 * Read off `BLOCK_CLOSE`, the same property `ownChildNodes` skips a block by — so a comment that
 * merely looks like an anchor, which a shell is entitled to write, is not mistaken for one.
 */
function firstHostedBlock(parent: ChildNode): ChildNode | null {
  /**
   * Asked of the element before it is asked of its children.
   *
   * Nearly every element answers no, and used to answer it after visiting every child — measured on
   * a 500-row list moving one row, 500 sibling steps to find nothing. `ChildrenRegion.place` marks
   * the targets it uses, so the ones that were never a portal's target stop here. See
   * `HOSTS_A_BLOCK` for why the mark is never taken off again.
   */
  if ((parent as unknown as { [HOSTS_A_BLOCK]?: true })[HOSTS_A_BLOCK] !== true) return null;

  for (let node = parent.firstChild; node !== null; node = node.nextSibling) {
    if (node.nodeType === 8 && blockCloseOf(node) !== undefined) return node;
  }
  return null;
}

/** Marks a node that is not in the parent yet, so it has no current position. */
const NOT_PLACED = -1;

/**
 * The indices of `orderedNodes` that may stay where they are.
 *
 * A freshly built node can never be one of them — it has to be inserted no
 * matter where it lands — so those entries are taken out before the longest
 * increasing subsequence is computed, and the result is mapped back to indices
 * in the original array.
 *
 * Splitting only when there IS a new node keeps the common render — a reorder
 * with nothing added — on exactly the path it was on before: one LIS over the
 * positions, no extra arrays.
 */
function keptInOrder(current: number[], fresh: number): number[] {
  if (fresh === 0) return longestIncreasingSubsequence(current);
  // Everything is new, so nothing can be kept. Also guards the LIS helper, which
  // assumes a non-empty input.
  if (fresh === current.length) return [];

  const placedIndex: number[] = [];
  const placedPosition: number[] = [];
  for (let n = 0; n < current.length; n++) {
    if (current[n] === NOT_PLACED) continue;
    placedIndex.push(n);
    placedPosition.push(current[n]);
  }

  const keptAmongPlaced = longestIncreasingSubsequence(placedPosition);
  const keep: number[] = new Array(keptAmongPlaced.length);
  for (let k = 0; k < keptAmongPlaced.length; k++) {
    keep[k] = placedIndex[keptAmongPlaced[k]];
  }
  return keep;
}

// `reorderChildrenNaive` lived here. It was the fallback for "a node that is not
// a child of this parent", which used to mean something had gone wrong. Since
// the children diff hands new nodes over uninserted, that case is now the normal
// one and the LIS path handles it — see keptInOrder. Nothing called this.

/**
 * Indices of a longest increasing subsequence of `values`, ascending.
 * Those are the nodes that may stay put; every other node has to move.
 * O(n log n) — patience sorting with predecessor links.
 */
function longestIncreasingSubsequence(values: number[]): number[] {
  const length = values.length;
  const predecessor = new Array<number>(length);
  // Indices of the current best subsequence, by length.
  const result: number[] = [0];

  for (let i = 1; i < length; i++) {
    const value = values[i];
    const last = result[result.length - 1];

    if (values[last] < value) {
      predecessor[i] = last;
      result.push(i);
      continue;
    }

    // Binary search for the first entry not smaller than `value`, and take its
    // place: a smaller tail leaves more room for what comes after.
    let low = 0;
    let high = result.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[result[middle]] < value) low = middle + 1;
      else high = middle;
    }

    if (value < values[result[low]]) {
      if (low > 0) predecessor[i] = result[low - 1];
      result[low] = i;
    }
  }

  // Walk the predecessor links back to turn the tails into the real sequence.
  let cursor = result.length;
  let node = result[cursor - 1];
  while (cursor-- > 0) {
    result[cursor] = node;
    node = predecessor[node];
  }

  return result;
}

function applyDiffOnTextNode(vnode: string, enhancedNode: ChildNode): void {
  if (enhancedNode.textContent !== vnode) enhancedNode.textContent = vnode;
}

/**
 * A component that is staying put takes the parent's new props, and nothing else happens here.
 *
 * Its DOM is not touched: taking props may schedule a render (`addTaskToQueue`), and that render is
 * what reconciles its own block later in the drain. The region — its entries, its node order — is
 * the same object throughout, so the parent's `flattenEntries` keeps reporting the nodes that are
 * really there.
 */
function updateComponentRegion(region: ComponentRegion, vnode: VNodeComponent): void {
  const component = region.instance;

  /**
   * `@StableProps` on a COMPONENT, applied here because here is where the parent's JSX arrives.
   *
   * An object literal in JSX is a fresh reference on every render, so `<Panel filter={{ q }} />`
   * hands the child a changed prop every time and re-renders it forever. A declared prop gets back
   * the identity it already had while its contents match — the same `resolveStable` a hook's props
   * go through, and the same reason: one declaration, one behaviour.
   *
   * Before every comparison below rather than inside one, so nothing downstream needs a special
   * case: once the reference is the previous one, the bag comparison, the signals and `@watchProp`
   * all see what they would see if the parent had never rebuilt it.
   */
  const componentRuntime = component[COMPONENT_RUNTIME];
  const declaredStable = (component.constructor as { [STABLE_PROPS]?: readonly string[] })[STABLE_PROPS];
  // Then markup — `children`, a slot, a node handed down — that says the same as last time keeps last
  // time's object, so a parent's render does not re-render a child whose markup did not change. See
  // `helpers/settleMarkup.ts`.
  const nextProps = settleProps(vnode.attributes ?? {}, componentRuntime.rawProps, declaredStable);

  const takeProps = !arePropsBagsEqual(componentRuntime.rawProps, nextProps);

  if (takeProps) {
    const prevRaw = componentRuntime.rawProps;
    const nextRaw = nextProps;

    componentRuntime.rawProps = nextRaw;

    // Only the props something besides the render reads have a signal to tell.
    const signals = componentRuntime.propsSignals;
    if (signals !== undefined) {
      for (const key in nextRaw) {
        const newValue = nextRaw[key];
        const oldValue = prevRaw[key];

        if (oldValue !== newValue) {
          const sig = signals[key];
          if (sig) sig.set(newValue);
        }
      }

      for (const key of Object.keys(prevRaw)) {
        if (!(key in nextRaw)) {
          const sig = signals[key];
          if (sig) sig.set(undefined);
        }
      }
    }

    addTaskToQueue(component);
  }
}

/**
 * The component branch of `reconcileEntries` — adopt the region that was here, or build one.
 *
 * `owner` is what makes adoption possible across a render: the `key` the parent wrote, otherwise the
 * child slot. Those are the two channels a list row is matched on, and a component gets them for the
 * same reason — position holds until a conditional sibling appears, and then only a key can say what
 * moved where. `normalizeChildren` leaves a `false` hole where a conditional child renders nothing,
 * so a slot does not shift under its siblings and the unkeyed case is stable in practice.
 *
 * A DIFFERENT class in the same slot is not an adoption: the previous region is left in
 * `previousRegions` to be disposed, and a fresh component is built. The region names the class it was
 * built from, which is what makes that answerable without a node to read it off.
 */
function reconcileComponentEntry(
  vnode: VNodeComponent,
  owner: unknown,
  before: ComponentRegion | undefined,
  placeholderComponent: MaybeComponent,
  parent: ChildNode,
  unclaimed: (EnhancedChildNode | DONE)[],
): ComponentRegion {
  if (before !== undefined && before.definition === vnode.name) {
    updateComponentRegion(before, vnode);
    // A region that moved between parents takes its nodes with it, so state relocates rather than
    // being rebuilt beside a stale copy. The reorder does the moving; this only records where.
    before.parent = parent;
    return before;
  }

  /**
   * A DIFFERENT class in this slot, so the one that was here has to go — by hand.
   *
   * It has already been taken out of `previousRegions`, which is the map the loop's own teardown
   * pass walks at the end. Leaving it there would mean nothing ever unmounts its nodes or runs its
   * `@destroyed`: measured as `["alpha", "beta", "tail"]` where the replaced row must leave —
   * the old markup sitting beside the new, and a live component behind it.
   */
  if (before !== undefined) {
    collectRegionNodes(before, unclaimed);
    disposeRegions([before]);
  }

  return buildComponentRegion(vnode, placeholderComponent, owner, parent);
}

/** The identity a component region is found by next render: its key, or the slot it occupies. */
export function componentRegionOwner(vnode: VNodeComponent, slot: number): string {
  const key = vnode.attributes?.key;
  return key == null ? `c${slot}` : `k${String(key)}`;
}

/**
 * Searches for a similar node in the existing children list.
 * Optimization: It first checks the 'preferredIndex' (the current loop position).
 * In most UI updates, nodes stay in the same order, allowing O(1) lookup.
 * If that fails, it performs a linear search from `low`.
 *
 * `low` is the first pool entry that is not already claimed. Everything below it is `DONE` and
 * can never match, so starting at 0 re-walked the whole claimed prefix on every call: appending
 * 100 rows to a list of 2900 spent 290k steps proving there was nothing to find.
 */
function findIndexOfSimilarNodes(
  virtualNode: ComponentChild,
  cloneChildren: (EnhancedChildNode | DONE)[],
  preferredIndex: number,
  low: number,
): number {
  const cloneChildrenLength = cloneChildren.length;

  if (preferredIndex < cloneChildrenLength) {
    const candidateAtPosition = cloneChildren[preferredIndex];
    if (candidateAtPosition !== DONE && areSimilarNodes(candidateAtPosition, virtualNode)) {
      return preferredIndex;
    }
  }

  for (let j = low; j < cloneChildrenLength; j++) {
    const candidate = cloneChildren[j];

    if (candidate === DONE) continue;

    if (areSimilarNodes(candidate, virtualNode)) {
      return j;
    }
  }

  return -1;
}

/**
 * Releases the reactive scopes the regions under a record hold.
 *
 * `For` did this from its own `@destroyed`: the hook instance WAS the thing being
 * unmounted, so the teardown had somewhere to live. A `list()` region has no
 * instance — its state rides on the parent's record — so whoever destroys the
 * record has to release it. Without this, every item that read an ANCESTOR's
 * signal stays subscribed to it after the page stops showing the list.
 *
 * Measured on the old code: removing a list of three items left 1 live listener
 * on the provider's signal instead of 0, and the whole subtree stayed reachable
 * through it. See `ScopeCleanup.test.tsx`, which fails without this call.
 */
export function disposeRegions(entries: RecordEntry[]): void {
  startLettingGo();
  try {
    disposeEach(entries);
  } catch (error) {
    stopLettingGo(true);
    throw error;
  }
  stopLettingGo();
}

/** `disposeRegions`, inside one teardown: a ref's callback is told once all of it is let go of. */
function disposeEach(entries: RecordEntry[]): void {
  for (const entry of entries) {
    if (!isRegion(entry)) {
      /**
       * A plain node, which may hold whole components deeper down — and they have to go FIRST.
       *
       * An element between two components is not a region: it is one node in this record, keeping a
       * record of its own for the components among ITS children, and an element with none keeps no
       * record at all, so the search goes through the DOM. Skipping it left every such component to
       * whatever removed the nodes afterwards, which runs after this — so a child's `@destroyed` ran
       * after its parent's. Measured on `<Middle><div><Leaf/></div></Middle>`: `["middle", "leaf"]`,
       * where a teardown can only be written against `["leaf", "middle"]`.
       *
       * Every caller of this is dropping the nodes it passes, so the node's own teardown belongs
       * here, and running it twice is harmless — the record is cleared as it goes.
       */
      unmountNodeInPlace(entry);
      continue;
    }
    // Regions nest, and only the outermost is reachable from the record. Inside-out: a child's
    // `@destroyed` must run while its parent is still standing, which is the order the DOM walk
    // gave when a component was an element and its children were under it.
    disposeEach(entry.entries);

    if (isComponentRegion(entry)) {
      /**
       * This is where a component is torn down now — not the DOM walk.
       *
       * A component has no node of its own: it may own two, or none, so there is nothing to hang a
       * back-reference off and a DOM walk cannot find one. The record is the only thing that knows an
       * instance is here, so the record is what releases it. Reached from every path that drops nodes,
       * because each one already calls `releaseChildRecord` or `disposeRegions` on what it drops.
       */
      lifecycleCleanupManagement(entry.instance);
      // A row's vnode, held for the next render to find the region by — let go of, as a row's element lets go
      // of its own in `unmountNodeInPlace`.
      const held = entry as WrittenFrom;
      if (held[WRITTEN_FROM] !== undefined) held[WRITTEN_FROM] = undefined;
      continue;
    }

    entry.engine?.dispose();
  }
}

export function releaseChildRecord(node: EnhancedChildNode): void {
  /**
   * A `ChildrenRegion`'s block, whose host element is being removed.
   *
   * The record on this anchor is the REGION's, not the node's, so tearing it down behind the
   * region's back left it believing those components mounted — measured, its next reconcile adopted
   * a destroyed instance and carried its markup into the live DOM. It is handed the news instead,
   * and does the same teardown plus the bookkeeping only it can do.
   */
  const block = (node as unknown as { [BLOCK_OWNER]?: { hostRemoved(): void } })[BLOCK_OWNER];
  if (block !== undefined) {
    block.hostRemoved();
    return;
  }

  const record = node[CHILD_RECORD];
  if (record === undefined) return;
  disposeRegions(record);
  node[CHILD_RECORD] = undefined;
}

export function unmountChildrenNodes(children: (EnhancedChildNode | DONE)[], flushCommitWork = true) {
  // One teardown: a ref the children share is handed over once all of them are let go of.
  startLettingGo();
  try {
    for (const child of children) {
      if (child === DONE) continue;

      unmountNodeInPlace(child);
      child.remove();
    }
  } catch (error) {
    stopLettingGo(true);
    throw error;
  }
  stopLettingGo();

  /**
   * Teardown is a commit too, and a STANDALONE one — unmounting a root, or a test
   * harness clearing a container — is not reached from a drain, so nothing else
   * would run the commit-level work (a `Head`/`Portal` recompute) the `@destroyed`s
   * just queued. Cheap when there is nothing: the queue is empty on every teardown
   * that did not touch it.
   *
   * But when this runs INSIDE a larger commit — the children diff dropping stale
   * nodes, a `Portal` clearing its own — the enclosing `flushPostCommit` drains that
   * work once, at the end. Flushing here as well would run it mid-diff against a
   * half-built tree, and again after, defeating the once-per-commit batching `Head`
   * is built on. So those callers pass `false`.
   */
  if (flushCommitWork) flushAfterCommit();
}

/**
 * On a node let go of: the commit it was let go of in. A node is released once a commit: a region that is
 * dropped releases its nodes, and the same nodes are then taken out, or walked as their parent's children,
 * which asked them again. Measured on main, clearing 1,000 rows of five components: 10,000 nodes went, and the
 * walk visited 23,000. A node app code kept and put back in the page goes in a later commit, and is let go of
 * again. A commit ends where its commit-level work runs (`flushAfterCommit`), and unmounting a root ends one too.
 */
const RELEASED = Symbol("released");

type Released = { [RELEASED]?: number };

/**
 * Lets go of `node` and everything under it, once, and leaves it where it is: taking it out is its caller's.
 * Both ways a node goes come here — a record let go of (`disposeRegions`) and a pool's leftovers taken out
 * (`unmountChildrenNodes`) — and a node a dropped component released is then taken out as well, so the
 * second time it is asked in the same commit, it returns.
 */
export function unmountNodeInPlace(node: EnhancedChildNode): void {
  const held = node as EnhancedChildNode & Released & WrittenFrom;
  const commit = currentCommit();
  if (held[RELEASED] === commit) return;
  held[RELEASED] = commit;
  // A row's vnode holds its handlers and its children. Left on the element, it lives until the browser frees
  // the element itself, a collection later: measured as 0.56 MB still in use after one collection, once
  // 1,000 rows were cleared.
  if (held[WRITTEN_FROM] !== undefined) held[WRITTEN_FROM] = undefined;
  startLettingGo();
  try {
    releaseNode(node);
  } catch (error) {
    stopLettingGo(true);
    throw error;
  }
  stopLettingGo();
}

/**
 * Lets go of `node` and everything under it, everything under it first: a component inside an element, at any
 * depth, still finds the element's ref set while it cleans up. A node with a record has its children in it —
 * each child node and each region, in order — so they are released through the record, and the walk after it
 * lets go of only what the record does not name: a node app code put there, a root it mounted there. One that
 * hosts a block holds nodes its record does not name, and is walked as one without a record is.
 */
function releaseNode(node: EnhancedChildNode): void {
  if (node[CHILD_RECORD] !== undefined && (node as { [HOSTS_A_BLOCK]?: true })[HOSTS_A_BLOCK] !== true) {
    releaseChildRecord(node);
    releaseWithin(node);
  } else {
    releaseWithin(node);
    releaseChildRecord(node);
  }
  releaseRef(node);
  releaseField(node);
}

/**
 * Lets go of what each node under `parent` holds — a ref, a block's record, a field — deepest first.
 *
 * Walked by `firstChild` / `nextSibling`, not `childNodes`: a NodeList per node was most of the cost of
 * removing rows. Measured in Chromium on 1000 js-framework-benchmark rows, 7.3 ms against 2.3; on its
 * clear, a third of the time.
 *
 * The next node is the one this one had, while releasing it moved neither of them. Releasing can move
 * nodes: a block's anchor, told its host is going (`hostRemoved`), removes the block's nodes after it; a
 * ref's callback tearing down the widget it held takes the widget's host out, or moves it or its
 * neighbour. Then the walk starts over from the first child — letting a node go a second time does
 * nothing — so a second block in the same element is still told. What it sees is the node and the one
 * after it: a release that moves or takes out a node further on goes unseen, as it did when the walk
 * read a live `childNodes`.
 */
function releaseWithin(parent: Node): void {
  let child = parent.firstChild as EnhancedChildNode | null;
  while (child !== null) {
    const next = child.nextSibling;
    // A node its parent's record let go of in this commit is not asked again.
    if ((child as Released)[RELEASED] !== currentCommit()) releaseNode(child);
    const stayed = child.parentNode === parent;
    if (stayed && child.nextSibling === next) child = next as EnhancedChildNode | null;
    // A last node that took itself out leaves nothing after it.
    else if (!stayed && next === null) child = null;
    else child = parent.firstChild as EnhancedChildNode | null;
  }
}

/** An `<input>` the tree takes away answers no more of its own edits — see `inputRemoved`. */
function releaseField(node: EnhancedChildNode): void {
  if (node.nodeName === "INPUT") inputRemoved(node as unknown as HTMLInputElement);
}

/**
 * A ref must not outlive the node it points at. Left set, `current` holds a
 * detached element: it reads as present, `focus()` and friends do nothing, and
 * the subtree stays reachable. It goes to another element that holds it, or to
 * `null` — see `letGoOfRef` — once the teardown is over, never to one going with it.
 */
function releaseRef(node: EnhancedChildNode): void {
  if (node[REF_SYM] !== undefined) letGoOfRef(node as EnhancedHTMLNode);
}

/**
 * Core reconciliation logic to determine if an enhanced node can be reused.
 * A node is reusable if it shares the same type, key, and definition.
 */
function areSimilarNodes(enhancedNode: EnhancedNode | EnhancedChildNode, virtualNode: ComponentChild): boolean {
  if (typeof virtualNode === "string") {
    return enhancedNode.nodeType === 3;
  }

  if (!enhancedNode || enhancedNode.nodeType === 3) return false;

  // Different builders, different things. A node Panel built for itself must
  // never be claimed for a vnode its caller passed in, however alike they look.
  // 0 is its own group, not a wildcard: a vnode built outside any render — a
  // module-level `const foo = <div/>`, a field initializer — matches only other
  // such vnodes. See core/origin.ts.
  const vOrigin = virtualNode[ORIGIN_SYM];
  const eOrigin = enhancedNode[ORIGIN_SYM];
  if (vOrigin !== eOrigin) return false;

  const vKey = virtualNode.attributes?.key;
  const eKey = enhancedNode[KEY_SYM];

  const hasVKey = vKey != null;
  const hasEKey = eKey != null;

  if (hasVKey || hasEKey) {
    if (String(vKey) !== String(eKey)) return false;
  }

  /**
   * Only markup reaches here, so the tag is the whole question.
   *
   * The pool this searches holds plain nodes; a component is a region and never enters it. That
   * closes a hole this function used to have to guard by hand: `{on ? <Child /> : <span>gone</span>}`
   * with `Child` hosted on a `<span>` claimed the component's element for the plain one, dropping a
   * live instance with no teardown. There is no host element to be confused for a `<span>` now, and
   * a component that stops being rendered loses its region — which is what runs its `@destroyed`.
   */
  // A block matches only a node cloned from the same template, and a node cloned from one only a block of
  // it.
  const vBlock = blockOf(virtualNode);
  const eBlock = blockStateOf(enhancedNode);
  if (vBlock !== undefined || eBlock !== undefined) return vBlock?.template === eBlock?.template;

  return enhancedNode.nodeName === virtualNode.name;
}

export function buildComponentRegion(
  vnode: VNodeComponent,
  placeholderComponent: MaybeComponent,
  owner: unknown,
  parent: ChildNode,
): ComponentRegion {
  const placeholderComponentRuntime = placeholderComponent?.[COMPONENT_RUNTIME];
  // The parent's own object, shared until this component publishes on it — see `contextToWrite`.
  const currentContext = placeholderComponent?.[GLOBAL_RUNTIME].context ?? (Object.create(null) as Context);

  // Inherit the side we're rendering on from the parent. The module-level env is
  // only consulted for a root mount (no parent), which always happens inside a
  // synchronous section — see renderEnv.ts for why that matters.
  const env = placeholderComponentRuntime ? placeholderComponentRuntime.env : getRenderEnv();
  // Its serialized fields remember their initializers' values for the hydration blob, on the server alone.
  const wasOnServer = constructingOnServer(env === "server");
  let component: BaseComponent;
  try {
    component = componentFactory(vnode.name, vnode.attributes, currentContext);
  } finally {
    constructingOnServer(wasOnServer);
  }
  const componentRuntime = component[COMPONENT_RUNTIME];
  const runtime = component[GLOBAL_RUNTIME];
  componentRuntime.isInitialized = true;

  if (placeholderComponentRuntime) {
    componentRuntime.depth = placeholderComponentRuntime.depth + 1;
    componentRuntime.parent = placeholderComponent;
  }

  componentRuntime.env = env;

  // Same inheritance rule as `env`, and for the same reason — a component created
  // during the server's drain loop, long after the module-level flag is clear,
  // still reaches the render it belongs to through its parent.
  componentRuntime.serverWork = placeholderComponentRuntime
    ? placeholderComponentRuntime.serverWork
    : getServerWorkCollector();

  // The portal block this is built in: the region being reconciled, or else the parent's — a
  // component a re-render inside the block builds is in that block too.
  componentRuntime.block = enclosingBlock.current ?? placeholderComponentRuntime?.block;

  // Client render skips server-only lifecycle; server render skips client-only.
  const onServer = env === "server";
  const skipEnv = onServer ? "client" : "server";

  // DEV lint: on the server, capture props post-construction so we can flag
  // state that create/mount sets but doesn't persist (undefined after hydration).
  // Kept in a plain `if (__DEV__)` block so prod builds strip it (and the import).
  let lintBefore: ReturnType<typeof snapshotOwnProps> | undefined;
  if (__DEV__) {
    if (onServer) lintBefore = snapshotOwnProps(component);
  }

  // Attribute timers started by this component's lifecycle to it (RMD006).
  // Saved and restored rather than just set: createComponent nests, because a
  // child is built from inside the parent's diff — and the parent still has
  // mounts and effects to run once that returns.
  let previousTimerOwner: BaseComponent | undefined;
  if (__DEV__) {
    previousTimerOwner = timerOwner.component;
    timerOwner.component = component;
  }

  try {
    return buildComponent(component, vnode, runtime, skipEnv, lintBefore, owner, parent);
  } catch (e) {
    // The build failed, but the component was already CONSTRUCTED and its
    // @created may already have run and taken something — a subscription, a
    // hand-written listener, an open connection.
    //
    // Nothing else would ever tear it down. Teardown is reached from `disposeRegions`, which walks
    // the child record, and this component never got an entry in one: `render()` threw before there
    // were children, or `@created` threw before `render()`. So it is unreachable and whatever it
    // took leaks for the life of the page.
    //
    // Runs unconditionally, not only when @created completed. @destroyed may
    // therefore see a half-initialised component and has to tolerate that —
    // `runCleanup` already isolates a throwing cleanup so one bad @destroyed
    // cannot take the rest with it. Leaking less was preferred to the more
    // predictable rule of skipping cleanup for a component that never finished
    // mounting.
    lifecycleCleanupManagement(component);
    throw e;
  } finally {
    if (__DEV__) {
      timerOwner.component = previousTimerOwner;
    }
  }
}

function buildComponent(
  component: BaseComponent,
  vnode: VNodeComponent,
  runtime: Runtime,
  skipEnv: "client" | "server",
  lintBefore: ReturnType<typeof snapshotOwnProps> | undefined,
  owner: unknown,
  parent: ChildNode,
): ComponentRegion {
  const componentRuntime = component[COMPONENT_RUNTIME];

  for (const create of runtime.lifecycles.creates) {
    if (create.env !== skipEnv) create.cb(componentRuntime.env);
  }

  // Record each watchProp selector's starting value; mount is not a change, so
  // no callback fires here.
  seedWatchProps(component);

  /**
   * The render's children go straight into the region — there is no element in between.
   *
   * Built detached, exactly as a plain child is: `reconcileEntries` hands its nodes over uninserted
   * and the CALLER's reorder places them, after the nodes this render drops have been unmounted.
   * `flattenEntries` walks into this region, so a fresh component's nodes are in the parent's
   * ordered list without the parent knowing there is a region there at all.
   */
  const children = generateRenderOutput(component);
  const unclaimed: (EnhancedChildNode | DONE)[] = [];
  // A component's lists report to the component, which re-renders itself: no row above it, and no
  // region's host, is theirs. Only here, where the component is BUILT and its render reconciled on
  // the spot — taking new props only queues a render, which runs from a drain.
  const inner = reconcileAtTopLevel(children, NO_ENTRIES, component, parent, unclaimed);

  const region: ComponentRegion = {
    owner,
    definition: vnode.name,
    instance: component,
    entries: inner.entries,
    parent,
  };

  componentRuntime.region = region;

  // Queued, not called: the nodes are inserted by the CALLER after this returns, so running any of
  // this here meant running it before they were in the document. Queued in the order they used to
  // run — mounts, lint, then effects — so only the timing moved. See core/commit.ts.
  if (runtime.lifecycles.mounts.length > 0) queueMounts(component, runtime, skipEnv);

  if (__DEV__) {
    // After the mounts, as before: this lint is about fields @created AND @mounted
    // set, so it has to see both.
    if (lintBefore) {
      queueLint(component, lintBefore);
    }
  }

  // Deferred with the rest, not left inline: this runs effects for the first time, and running it
  // inline would move it ahead of @mounted. No-op on the server.
  queueComponentEffects(component);
  return region;
}

function componentFactory(component: ComponentClassKind, props: Record<string, unknown>, ctx: Context): BaseComponent {
  const instance = new component(props, ctx);
  finishConstruction(instance);
  return instance;
}

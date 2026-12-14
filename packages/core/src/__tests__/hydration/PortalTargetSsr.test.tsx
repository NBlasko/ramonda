import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { Component } from "../../base/Component";
import { state, created } from "../../base/decorators";
import { Portal } from "../../base/Portal";
import { list } from "../../base/list";
import { portalTarget, PORTAL_TARGET_ATTR } from "../../base/portalTarget";
import { renderPage, renderDocument, renderStatic } from "../../index";
import { portalTargetContainers } from "../../base/portalTarget";
import { hydrateRoot } from "../../hydration/hydrate";
import { unmountChildrenNodes } from "../../core/DiffAndMerge";
import { instanceOf } from "../../test/setup";

/**
 * A portal into a target that is NOT `document.head`, across the server→client
 * boundary.
 *
 * `document.head` worked because the server's document has one. Every other
 * target is a live `Element`, and on the server there is no such thing: the shell
 * is a string the app assembles AFTER the render, so the `<div>` a modal wants to
 * live in does not exist while the tree is being built. That is the whole reason
 * a body target was client-only.
 *
 * So a target outside the app's root is named rather than pointed at.
 * `portalTarget("modals")` is a token: on the server it collects into a detached
 * container the page hands back, on the client it resolves to the element the
 * shell emitted — and the block inside it is delimited by the same anchors every
 * portal block is, so hydration adopts it exactly like a head one.
 *
 * A target INSIDE your own render stays an ordinary `Element` — you have the
 * node, and that is the "inline" case Portal already documents.
 */

const modals = portalTarget("modals");

function containers(): Element[] {
  return [...document.querySelectorAll(`[${PORTAL_TARGET_ATTR}]`)];
}

beforeEach(() => vi.spyOn(console, "log").mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  for (const node of containers()) node.remove();
});

describe("a portal into a named target", () => {
  test("the server collects its block, keyed by the target's name", async () => {
    class Page extends Component {
      portal = this.use(Portal, () => ({
        children: <div class="modal">hello</div>,
        target: modals,
      }));
      render() {
        return <p>page</p>;
      }
    }

    const page = await renderPage(<Page />);

    // Not in the body — that is the point of a portal.
    expect(page.body).not.toContain("modal");
    expect(page.portals.modals).toContain('class="modal"');
    expect(page.portals.modals).toContain("hello");
  });

  test("renderDocument puts each collected block in a container of its own", async () => {
    class Page extends Component {
      portal = this.use(Portal, () => ({
        children: <div class="modal">hello</div>,
        target: modals,
      }));
      render() {
        return <p>page</p>;
      }
    }

    const html = renderDocument(await renderPage(<Page />));

    expect(html).toContain(`<div ${PORTAL_TARGET_ATTR}="modals">`);
    expect(html).toContain('class="modal"');
    // After the app root, so a modal is not inside the stacking context it is
    // trying to escape.
    expect(html.indexOf(`${PORTAL_TARGET_ATTR}="modals"`)).toBeGreaterThan(html.indexOf('id="app"'));
  });

  test("the client adopts the server's block instead of building a second one", async () => {
    class Page extends Component {
      portal = this.use(Portal, () => ({
        children: <div class="modal">hello</div>,
        target: modals,
      }));
      render() {
        return (
          <div>
            <p>page</p>
          </div>
        );
      }
    }

    const page = await renderPage(<Page />);

    // What the browser receives: the shell's container, and the app root.
    document.body.insertAdjacentHTML("beforeend", `<div ${PORTAL_TARGET_ATTR}="modals">${page.portals.modals}</div>`);
    const serverModal = document.querySelector(".modal");
    expect(serverModal).not.toBeNull();

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = page.body;

    hydrateRoot(<Page />, container);
    await Promise.resolve();

    expect(document.querySelectorAll(".modal")).toHaveLength(1);
    expect(document.querySelector(".modal")).toBe(serverModal);

    unmountChildrenNodes([container as unknown as never]);
    expect(document.querySelectorAll(".modal")).toHaveLength(0);
    container.remove();
  });

  /**
   * A list one element down in an adopted block, and a signal only its row callback reads. The block
   * hands the list its own host on this path too — hydration builds the list, not the diff — so the
   * row's change reconciles the block rather than only re-rendering the owner, whose factory cache
   * is clean. See `enclosingHost`.
   */
  test("a list inside an element in an adopted block still updates its row", async () => {
    class Page extends Component {
      @state rows = ["a", "b"];
      @state highlight = "";
      portal = this.use(Portal, () => ({
        children: (
          <ul class="modal">
            {list(this.rows, (r: string) => (
              <li key={r}>{r === "b" ? this.highlight : r}</li>
            ))}
          </ul>
        ),
        target: modals,
      }));
      render() {
        return <p>page</p>;
      }
    }

    const page = await renderPage(<Page />);
    document.body.insertAdjacentHTML("beforeend", `<div ${PORTAL_TARGET_ATTR}="modals">${page.portals.modals}</div>`);
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = page.body;

    hydrateRoot(<Page />, container);
    await Promise.resolve();
    const app = instanceOf<Page>(container.querySelector("p"));

    app.highlight = "on";
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect([...document.querySelectorAll(".modal li")].map((li) => li.textContent)).toEqual(["a", "on"]);
    unmountChildrenNodes([container as unknown as never]);
    container.remove();
  });

  /**
   * A portal inside a portal, served and adopted: the component the client restores inside the outer
   * block knows that block, so its own portal closes with it — the same rule a client build follows.
   */
  test("an adopted portal inside an adopted one closes with it", async () => {
    const menus = portalTarget("menus");
    class Dialog extends Component {
      menu = this.use(Portal, () => ({ children: <ul class="menu">pick</ul>, target: menus }));
      render() {
        return <div class="modal">dialog</div>;
      }
    }
    class Page extends Component {
      @state open = true;
      portal = this.use(Portal, (self: Page) => ({
        children: <Dialog />,
        target: (self.open ? modals : undefined) as never,
      }));
      render() {
        return <p>page</p>;
      }
    }

    const page = await renderPage(<Page />);
    document.body.insertAdjacentHTML("beforeend", `<div ${PORTAL_TARGET_ATTR}="modals">${page.portals.modals}</div>`);
    document.body.insertAdjacentHTML("beforeend", `<div ${PORTAL_TARGET_ATTR}="menus">${page.portals.menus}</div>`);
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = page.body;
    const served = document.querySelector(".menu");
    expect(served).not.toBeNull();

    hydrateRoot(<Page />, container);
    await Promise.resolve();
    const app = instanceOf<Page>(container.querySelector("p"));
    expect(document.querySelector(".menu")).toBe(served);

    app.open = false;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.querySelector(".menu")).toBeNull();
    unmountChildrenNodes([container as unknown as never]);
    container.remove();
  });

  test("a component inside one restores the state the server gave it", async () => {
    // The same promise a head portal got: the block goes through the ordinary
    // hydration walk, so a component in it is hydrated rather than rebuilt.
    let clientCreates = 0;

    class Dialog extends Component {
      @state n = 0;

      @created({ env: "server" })
      fill(): void {
        this.n = 7;
      }

      @created({ env: "client" })
      count(): void {
        clientCreates++;
      }

      render() {
        return <div class="dialog">{String(this.n)}</div>;
      }
    }

    class Page extends Component {
      portal = this.use(Portal, () => ({ children: <Dialog />, target: modals }));
      render() {
        return (
          <div>
            <p>page</p>
          </div>
        );
      }
    }

    const page = await renderPage(<Page />);
    expect(page.portals.modals).toContain(">7<");

    document.body.insertAdjacentHTML("beforeend", `<div ${PORTAL_TARGET_ATTR}="modals">${page.portals.modals}</div>`);
    const serverDialog = document.querySelector(".dialog");

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = page.body;

    hydrateRoot(<Page />, container);
    await Promise.resolve();

    expect(document.querySelector(".dialog")).toBe(serverDialog);
    expect(document.querySelector(".dialog")?.textContent).toBe("7");
    expect(clientCreates).toBe(1);

    unmountChildrenNodes([container as unknown as never]);
    container.remove();
  });

  test("with no server render, the container is made on demand", async () => {
    // A client-only app never receives a shell container. Building one keeps the
    // two paths the same shape, so a portal is not a thing that only works when
    // the page was server rendered.
    const { getDOM } = await import("../../test/setup");

    class Page extends Component {
      portal = this.use(Portal, () => ({
        children: <div class="modal">client</div>,
        target: modals,
      }));
      render() {
        return (
          <div>
            <p>page</p>
          </div>
        );
      }
    }

    const app = await getDOM<Page>(<Page />);
    await app.settle();

    const container = document.querySelector(`[${PORTAL_TARGET_ATTR}="modals"]`);
    expect(container).not.toBeNull();
    expect(container?.querySelector(".modal")?.textContent).toBe("client");
    expect(app.container.querySelector(".modal")).toBeNull();
  });
});

/**
 * The BAKED path collects them too.
 *
 * `renderPage` hands back `portals`; `renderStatic` — the build-time render that proves a page
 * holds no per-request data — did not. So a prerendered page dropped every named portal block on
 * the floor: the file looked correct, and the client built the modal a second time on hydration
 * because there was no container to adopt.
 *
 * It could only show up in a real static build, which is why nothing here caught it.
 */
describe("a portal into a named target, on a prerendered page", () => {
  test("renderStatic collects the blocks the way renderPage does", async () => {
    class Page extends Component {
      portal = this.use(Portal, () => ({
        children: <div class="modal">baked</div>,
        target: modals,
      }));
      render() {
        return <p>page</p>;
      }
    }

    const baked = await renderStatic(<Page />, new URL("http://localhost/"));

    expect(baked.blockedBy).toBeUndefined();
    expect(baked.html).not.toContain("modal");
    expect(baked.portals?.modals).toContain('class="modal"');
    expect(baked.portals?.modals).toContain("baked");
  });
});

/**
 * What a finished render leaves standing.
 *
 * `renderPage` resets the head in its `finally` for a reason it states itself — it "keeps a
 * long-lived server process from carrying a rendered page's tags between requests". The same
 * argument applies to a portal's containers, which hold whole DOM subtrees rather than a few head
 * tags, and they were not cleared. Not a wrong page: the reset at the START of the next render
 * makes the output correct either way. It is one request's nodes kept alive until another arrives.
 *
 * Measured before the fix: a container still held 31 characters of the last page after
 * `renderPage` returned, and none after `renderStatic`, which cleared both.
 */
describe("after the markup has been captured", () => {
  test("neither render leaves a page's portal nodes standing", async () => {
    class Page extends Component {
      portal = this.use(Portal, () => ({ children: <div class="modal">held</div>, target: modals }));
      render() {
        return <p>page</p>;
      }
    }

    const page = await renderPage(<Page />);
    expect(page.portals.modals).toContain("held");
    expect([...portalTargetContainers()].map((c) => c.innerHTML)).toEqual([]);

    const baked = await renderStatic(<Page />, new URL("http://localhost/"));
    expect(baked.portals?.modals).toContain("held");
    expect([...portalTargetContainers()].map((c) => c.innerHTML)).toEqual([]);
  });
});

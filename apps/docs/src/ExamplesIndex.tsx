import { Component, list } from "@ramonda/core";
import type { RamondaNode, VNode } from "@ramonda/core";
import { demos } from "./demos";
import { Demo } from "./Demo";

/**
 * Every demo in the registry, rendered on one page.
 *
 * It exists so the registry cannot rot quietly: a demo that throws, leaks or
 * fails to hydrate shows up here rather than waiting for whichever prose page
 * happens to reference it. It is also the page to open after changing anything
 * in the framework — thirteen components exercising most of the API, all on one
 * screen.
 */
/** Read once: a fresh `Object.keys()` every render would be a new array each time. */
const demoNames = Object.keys(demos);

export class ExamplesIndex extends Component {
  renderDemo(name: string): VNode {
    return <Demo key={name} name={name} titled={true} />;
  }

  render(): RamondaNode {
    return (
      <div>
        <div className="examples">{list(demoNames, this.renderDemo)}</div>
      </div>
    );
  }
}

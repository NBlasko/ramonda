import { Component, bootstrap, created, list, state } from "@ramonda/core";
import { created as onCreate, state as reactive } from "@ramonda/core";
import * as ui from "./barrel";
import * as named from "./named";
import * as own from "./own";

const kit = ui;
import { created as barrelCreated, list as barrelList, state as barrelState } from "./barrel";

/** Written the ordinary way — every rule here reports something. */
class Plain extends Component {
  @state items: string[] = [];
  @state n = 0;

  @created
  start() {
    this.n = 1;
  }

  add(row: string) {
    this.items.push(row);
  }

  render() {
    this.n = 2;
    return (
      <div>
        <div>{this.items.length}</div>
      </div>
    );
  }
}

/** The same class, with both decorators imported under another name. */
class Aliased extends Component {
  @reactive items: string[] = [];
  @reactive n = 0;

  @onCreate
  start() {
    this.n = 1;
  }

  add(row: string) {
    this.items.push(row);
  }

  render() {
    this.n = 2;
    return (
      <div>
        <div>{this.items.length}</div>
      </div>
    );
  }
}

/** The same class again, reached through a star re-export. */
class ThroughABarrel extends Component {
  @barrelState items: string[] = [];
  @barrelState n = 0;

  add(row: string) {
    this.items.push(row);
  }

  render() {
    this.n = 2;
    return (
      <div>
        <div>{this.items.length}</div>
      </div>
    );
  }
}

/** The same class again, through a namespace of the barrel: `ui.state` names core's `state` too. */
class ThroughABarrelNamespace extends Component {
  @ui.state items: string[] = [];
  @ui.state n = 0;

  add(row: string) {
    this.items.push(row);
  }

  render() {
    this.n = 2;
    return (
      <div>
        <div>{this.items.length}</div>
      </div>
    );
  }
}

/** Through a namespace of a barrel that names core's `state` on its own line. */
class ThroughANamedNamespace extends Component {
  @named.state items: string[] = [];
  @named.state n = 0;

  add(row: string) {
    this.items.push(row);
  }

  render() {
    this.n = 2;
    return (
      <div>
        <div>{this.items.length}</div>
      </div>
    );
  }
}

/** Through a local holding the barrel's namespace: `kit.state` is still core's `state`. */
class ThroughALocalNamespace extends Component {
  @kit.state items: string[] = [];
  @kit.state n = 0;

  add(row: string) {
    this.items.push(row);
  }

  render() {
    this.n = 2;
    return (
      <div>
        <div>{this.items.length}</div>
      </div>
    );
  }
}

/** Extending core's `Component` through the barrel's namespace: still a component. */
class ExtendsThroughANamespace extends ui.Component {
  @state items: string[] = [];
  @state n = 0;

  add(row: string) {
    this.items.push(row);
  }

  render() {
    this.n = 2;
    return (
      <div>
        <div>{this.items.length}</div>
      </div>
    );
  }
}

/** Through a namespace of the app's OWN `state`: not core's, so no class rule has a field to judge. */
class ThroughAnOwnNamespace extends Component {
  @own.state items: string[] = [];
  @own.state n = 0;

  add(row: string) {
    this.items.push(row);
  }

  render() {
    this.n = 2;
    return (
      <div>
        <div>{this.items.length}</div>
      </div>
    );
  }
}

bootstrap(<Plain />, null);
bootstrap(<ThroughABarrel />, null);
bootstrap(<Aliased />, null);
bootstrap(<ThroughABarrelNamespace />, null);
bootstrap(<ThroughANamedNamespace />, null);
bootstrap(<ThroughAnOwnNamespace />, null);
bootstrap(<ThroughALocalNamespace />, null);
bootstrap(<ExtendsThroughANamespace />, null);

/**
 * A lifecycle decorator, three ways: `lifecycle-env` looks a decorator up by core's name for the rules
 * that ask WHEN a member runs, and asked without the step that answers a star re-export.
 */
declare function load(): Promise<void>;
class LoadsDirectly extends Component {
  @created
  async start() {
    await load();
  }
  render() {
    return <div />;
  }
}
class LoadsThroughABarrel extends Component {
  @barrelCreated
  async start() {
    await load();
  }
  render() {
    return <div />;
  }
}
class LoadsThroughABarrelNamespace extends Component {
  @ui.created
  async start() {
    await load();
  }
  render() {
    return <div />;
  }
}
bootstrap(<LoadsDirectly />, null);
bootstrap(<LoadsThroughABarrel />, null);
bootstrap(<LoadsThroughABarrelNamespace />, null);

/**
 * `list` three ways, asked through `importedFromCore` — the identity question for a FUNCTION, which
 * stopped at a star re-export as the decorator one did, and was asked of a plain name only.
 */
class ListsDirectly extends Component {
  @state items: string[] = [];
  render() {
    return (
      <ul>
        {list(this.items.filter(Boolean), (x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    );
  }
}
class ListsThroughABarrel extends Component {
  @barrelState items: string[] = [];
  render() {
    return (
      <ul>
        {barrelList(this.items.filter(Boolean), (x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    );
  }
}
class ListsThroughABarrelNamespace extends Component {
  @ui.state items: string[] = [];
  render() {
    return (
      <ul>
        {ui.list(this.items.filter(Boolean), (x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    );
  }
}
bootstrap(<ListsDirectly />, null);
bootstrap(<ListsThroughABarrel />, null);
bootstrap(<ListsThroughABarrelNamespace />, null);

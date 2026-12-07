import { Component, bootstrap, created, state } from "@ramonda/core";
import { created as onCreate, state as reactive } from "@ramonda/core";
import * as ui from "./barrel";
import * as named from "./named";
import * as own from "./own";

const kit = ui;
import { state as barrelState } from "./barrel";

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

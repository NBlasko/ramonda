import { Component } from "@ramonda/core";
import { guarded, settings } from "@acme/lib";
import { settings as reachedByPath } from "./lib/src/index";
import { esmSettings } from "./esm/settings";
import { ownSettings } from "./own";

class Row extends Component<{ conf: { dense: boolean } }> {
  render() {
    return <div />;
  }
}

export class Table extends Component {
  render() {
    return (
      <div>
        {/* Not reported: another package's function is read as its declaration, as an installed one is. */}
        <Row conf={settings()} />
        {/* Not reported: the same, reached by a relative path rather than the package's name. */}
        <Row conf={reachedByPath()} />
        {/* Not reported: what a package builds only in development is not the app's to change. */}
        <Row conf={guarded()} />
        {/* REPORTED — the project's own helper is read, as it always was. */}
        <Row conf={ownSettings()} />
        {/* REPORTED — a package.json with no name is a folder's settings, not another package. */}
        <Row conf={esmSettings()} />
      </div>
    );
  }
}

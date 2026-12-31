import { Component, list, state, created, mounted, destroyed } from "@ramonda/core";

// The order, shown rather than described. Mount the child and watch:
//
//   create → render → mount
//
// @created runs while the component is being built: there is no element yet, so
// nothing here can measure or focus anything. @mounted runs once the DOM this
// commit built is in the document — that is where DOM work belongs.
//
// Unmount it and @destroyed runs, while reactive values are still readable.
class Tracked extends Component<{ log: (line: string) => void }> {
  @created born() {
    this.props.log(`@created — element in document? ${document.getElementById("tracked") !== null}`);
  }

  @mounted ready() {
    this.props.log(`@mounted  — element in document? ${document.getElementById("tracked") !== null}`);
  }

  @destroyed gone() {
    this.props.log("@destroyed");
  }

  render() {
    this.props.log("render");
    return (
      <div>
        <span id="tracked">I am the tracked component.</span>
      </div>
    );
  }
}

export class LifecycleLog extends Component {
  @state shown = false;
  @state lines: string[] = [];

  // The child calls `log` while it renders. Reading `this.lines` there would have it
  // render again for every new line, so what was written is kept in a plain field.
  written: string[] = [];

  log(line: string): void {
    this.written.push(line);
    this.lines = [...this.written];
  }

  toggle() {
    this.shown = !this.shown;
  }

  clear() {
    this.written = [];
    this.lines = [];
  }

  renderLine(line: string) {
    return <li key={line}>{line}</li>;
  }

  render() {
    return (
      <div>
        <div>
          <p className="demo-row">
            <button type="button" onclick={this.toggle}>
              {this.shown ? "unmount it" : "mount it"}
            </button>
            <button type="button" onclick={this.clear}>
              clear log
            </button>
          </p>
          {this.shown ? <Tracked log={this.log} /> : null}
          <ul className="demo-log">{list(this.lines, this.renderLine)}</ul>
        </div>
      </div>
    );
  }
}

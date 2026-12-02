import { Component } from "@ramonda/core";
import { Home } from "./modules/home/Home";

// The app puts its modules together. Each feature is a module — a folder in src/modules/ — whose own
// files are what it offers and whose subfolders are its own; see AGENTS.md.
export class App extends Component {
  render() {
    return <Home />;
  }
}

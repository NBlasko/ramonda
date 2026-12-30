import { Component } from "@ramonda/core";

class Shared extends Component {
  language = navigator.language; // REPORT on the base
  render() {
    return <p>{window.innerWidth}</p>; // quiet: Based writes its own
  }
}

export class Based extends Shared {
  render() {
    return <p>{this.language}</p>;
  }
}

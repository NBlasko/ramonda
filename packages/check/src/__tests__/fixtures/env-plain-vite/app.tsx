import { Component } from "@ramonda/core";

/** A Ramonda app on plain Vite, with no `@ramonda/build`: Vite still exposes `VITE_*`. */
export class Api extends Component {
  render() {
    return <p>{import.meta.env.VITE_API_URL}</p>;
  }
}

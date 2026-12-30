import { Component } from "@ramonda/core";

/** Every way a file exports a class it declares, and one it keeps. */
export class Marked extends Component {}
class Listed extends Component {}
class Default extends Component {}
class Kept extends Component {}

export { Listed as Named };
export default Default;
export const kept = [Kept];

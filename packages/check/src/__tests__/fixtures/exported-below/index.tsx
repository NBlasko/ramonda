import { Component } from "@ramonda/core";

/**
 * A class exported by its own name further down is exported. One given out under another name is not, by the
 * name it is known by here: a package may export a `Chart` of its own beside it.
 */
export class Marked extends Component {}
class Listed extends Component {}
class Renamed extends Component {}
class Kept extends Component {}

export { Listed, Renamed as Another };
export const kept = [Kept];

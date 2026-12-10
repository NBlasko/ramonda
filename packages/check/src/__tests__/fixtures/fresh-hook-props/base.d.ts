import { Component } from "@ramonda/core";

/** A base class from an installed package. Its source wrote `@state count`; a `.d.ts` keeps no decorator. */
export declare class InstalledBase extends Component {
  count: number;
}

import { Component, type RamondaNode } from "@ramonda/core";

type Row = (id: number) => RamondaNode;

export declare class Grid extends Component<{ row: Row }> {
  render(): RamondaNode;
}
export declare class Framed extends Component<{ cell?: Row; head: Row; foot: () => string }> {
  render(): RamondaNode;
}
export declare class Between extends Component<{ cell: Row }> {
  render(): RamondaNode;
}
export declare class Perhaps extends Component<{
  later: Row;
  each: Row;
  ids: { id: number }[];
  safe: Row;
  measure: () => number;
}> {
  render(): RamondaNode;
}
export declare class Press extends Component<{ press: () => void }> {
  render(): RamondaNode;
}
export declare class Eager extends Component<{ measure: () => unknown }> {
  render(): RamondaNode;
}
export declare class Sized extends Component<{ size: () => { a: number; b: number } }> {
  render(): RamondaNode;
}
export declare class Loader extends Component<{ load: () => Promise<unknown> }> {
  render(): RamondaNode;
}
export declare class Footed extends Component<{ footer: () => RamondaNode }> {
  render(): RamondaNode;
}
export declare class Listed extends Component<{ cells: () => RamondaNode[] }> {
  render(): RamondaNode;
}

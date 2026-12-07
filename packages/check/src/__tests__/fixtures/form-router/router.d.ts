/** Stands in for `@ramonda/router`, mapped by this fixture's tsconfig: declarations, no render to read. */
import { Component } from "@ramonda/core";
/** Declared as the package declares it: a const holding a component class. */
export declare const Link: new (props: { href: string; children?: unknown }) => Component<{ href: string }>;
export declare class HashLevel extends Component<{ of: string; children?: unknown }> {}
export declare class RouteOutlet extends Component {}
export declare class Router extends Component<{ children?: unknown }> {}

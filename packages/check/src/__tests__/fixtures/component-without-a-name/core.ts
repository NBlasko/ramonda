// The shared stand-in, one component core ships for an app to extend, and one hook it ships.
import { Component, Hook } from "../framework";
export * from "../framework";
export declare class ErrorBoundary<P = Record<string, unknown>> extends Component<P> {}
export declare class Listener<P = Record<string, unknown>> extends Hook<P> {}
/** One of core's classes that is neither a component nor a hook. */
export declare class ServerRedirect extends Error {}

// What the composition examples may assume: a caller's own components, and a context pair the
// reader created with `createContext`.
export {};

declare global {
  /** A row of the reader's data, as a list draws it. */
  interface RowItem {
    id: string;
    name: string;
  }

  class Item extends Component<{ item: any }> {
    [key: string]: any;
    render(): any;
  }

  /** Where the portal examples send their children — the reader's own element, outside the app. */
  const modals: HTMLElement;

  class Dialog extends Component<any> {
    [key: string]: any;
    render(): any;
  }
  /** The consumer the context page keeps rendering — declared once so each block stays its own module. */
  class Badge extends Component<any> {
    [key: string]: any;
    render(): any;
  }
  class ThemeProvider extends Hook<any> {
    [key: string]: any;
  }
  class ThemeConsumer extends Hook<any> {
    theme: string;
    accent: string;
  }

  /** A factory the reader wrote — the lazy examples call it to show what is built where. */
  function make(...args: unknown[]): any;
}

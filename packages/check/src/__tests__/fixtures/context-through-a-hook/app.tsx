import { bootstrap, Component, createContext, Hook } from "@ramonda/core";

/** `@ramonda/query`'s own shape: the app never touches the pair, only the hooks that hold its halves. */
const [ClientProvider, ClientConsumer] = createContext({ client: 0 }, { label: "Client" });
const [ParamsProvider, ParamsConsumer] = createContext({ id: "" }, { label: "Params", optional: true });

class QueryClientProvider extends Hook {
  provider = this.use(ClientProvider, () => ({ client: 1 }));
}

class Query extends Hook {
  context = this.use(ClientConsumer);
  /** Optional, so a page that never asks for it owes nobody a provider. */
  params = this.use(ParamsConsumer);
}

/** Two hops: a hook built on the hook that reads. */
class Todos extends Hook {
  query = this.use(Query);
}

/** ✗ Mounted under `Bare`. ✓ Under `Covered`. */
class Page extends Component {
  todos = this.use(Todos);
  render() {
    return <p>page</p>;
  }
}

class Bare extends Component {
  render() {
    return <Page />;
  }
}

class Covered extends Component {
  client = this.use(QueryClientProvider);
  render() {
    return <Page />;
  }
}

/** ✓ Holds both halves itself, each through a hook. */
class Both extends Component {
  client = this.use(QueryClientProvider);
  todos = this.use(Todos);
  params = this.use(ParamsProvider, () => ({ id: "1" }));
  render() {
    return <p>both</p>;
  }
}

/** ✓ The provider is on the base class, whose fields initialise first. */
abstract class BasePage extends Component {
  client = this.use(QueryClientProvider);
}
class OnABase extends BasePage {
  todos = this.use(Todos);
  render() {
    return <p>base</p>;
  }
}

/** ✓ A provider of the app's own, built by extending the package's. */
class OwnProvider extends QueryClientProvider {}
class UnderItsOwn extends Component {
  client = this.use(OwnProvider);
  render() {
    return <Page />;
  }
}

/** ✓ A provider picked at runtime may be this one, for the hook beside it too. */
class Picked extends Component<{ provider: typeof QueryClientProvider }> {
  client = this.use(this.props.provider);
  todos = this.use(Todos);
  render() {
    return <p>picked</p>;
  }
}

/** ✓ A hook nothing here can read, as one from a package with no graph: it may publish anything. */
declare const KitProviders: typeof QueryClientProvider;
class UnderAKit extends Component {
  // ramonda-check-ignore the kit ships no graph
  kit = this.use(KitProviders);
  render() {
    return <Page />;
  }
}

/** ✓ A tag nothing resolves, with what it shows written by a method. */
declare const KitShell: (props: { children?: unknown }) => unknown;
class InAShell extends Component {
  page() {
    return <Page />;
  }
  render() {
    // ramonda-check-ignore the kit ships no graph
    return <KitShell>{this.page()}</KitShell>;
  }
}

/** ✗ A base class that publishes nothing hides nothing, as `Interval`'s in core. */
abstract class Scheduled extends Hook {}
class Interval extends Scheduled {}
class Ticks extends Component {
  every = this.use(Interval);
  render() {
    return <OnlyHere />;
  }
}
class OnlyHere extends Component {
  todos = this.use(Todos);
  render() {
    return <p>only here</p>;
  }
}

class App extends Component {
  render() {
    return (
      <main>
        <Bare />
        <Covered />
        <Both />
        <OnABase />
        <UnderItsOwn />
        <Picked provider={QueryClientProvider} />
        <UnderAKit />
        <InAShell />
        <Ticks />
      </main>
    );
  }
}

bootstrap(<App />, document.body);

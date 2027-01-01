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

class App extends Component {
  render() {
    return (
      <main>
        <Bare />
        <Covered />
        <Both />
      </main>
    );
  }
}

bootstrap(<App />, document.body);

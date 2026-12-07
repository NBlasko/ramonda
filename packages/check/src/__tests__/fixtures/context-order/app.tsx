import { bootstrap, Component, createContext, createContext as makeContext } from "@ramonda/core";
import {
  SizeConsumer,
  SizeProvider,
  ThemeConsumer,
  ThemeConsumer as Reads,
  ThemeProvider,
  ThemeProvider as Publishes,
} from "./theme";

/**
 * The same Provider under a local name — `const Publishes = ThemeProvider`.
 *
 * Not the import alias above, which `resolve` follows on its own: this is a second `const` in this
 * file, so the declaration behind it is a `VariableDeclaration` rather than the `BindingElement`
 * the pair was destructured from.
 */
const Local = ThemeProvider;

/** A pair built through an ALIASED `createContext` is still a pair. */
const [AliasProvider, AliasConsumer] = makeContext({ n: 0 }, { label: "Aliased" });

/** ✗ The consumer resolves before this component's own provider exists. */
export class AliasedPair extends Component {
  reads = this.use(AliasConsumer);
  writes = this.use(AliasProvider, () => ({ n: 1 }));
  render() {
    return <p>aliased pair</p>;
  }
}

/** ✗ Two Providers of one context, the second reached through that local name. */
export class ProvidesTwiceThroughALocal extends Component {
  one = this.use(ThemeProvider, () => ({ color: "slate" }));
  two = this.use(Local, () => ({ color: "amber" }));
  render() {
    return <p>local name</p>;
  }
}

/** The fault: the consumer resolves before this component's own provider exists. */
export class ConsumerFirst extends Component {
  outer = this.use(ThemeConsumer);
  own = this.use(ThemeProvider, () => ({ color: "amber" }));
  render() {
    return <p>consumer first</p>;
  }
}

/** The same, with something harmless between them — the order is what matters, not adjacency. */
export class WithAFieldBetween extends Component {
  outer = this.use(SizeConsumer);
  label = "in between";
  own = this.use(SizeProvider, () => ({ size: "l" }));
  render() {
    return <p>separated</p>;
  }
}

/** Renamed on import. The pair is known by where it was declared, not by what it is called here. */
export class RenamedBindings extends Component {
  reader = this.use(Reads);
  writer = this.use(Publishes, () => ({ color: "rose" }));
  render() {
    return <p>renamed</p>;
  }
}

// ── everything below is CORRECT and must stay silent ─────────────────────────────────────────

/**
 * Provider first. This is `this.use(QueryClientProvider)` followed by `this.use(Query, …)` — mount a
 * client, then query on it — and it is the arrangement the packages are built around.
 */
export class ProviderFirst extends Component {
  own = this.use(ThemeProvider, () => ({ color: "amber" }));
  mine = this.use(ThemeConsumer);
  render() {
    return <p>provider first</p>;
  }
}

/** Only a consumer. Whatever is above it is above it, and this rule has nothing to say. */
export class OnlyAConsumer extends Component {
  outer = this.use(ThemeConsumer);
  render() {
    return <p>consumer only</p>;
  }
}

/** Only a provider. */
export class OnlyAProvider extends Component {
  own = this.use(ThemeProvider, () => ({ color: "amber" }));
  render() {
    return <p>provider only</p>;
  }
}

/** Two DIFFERENT contexts. Consuming one above providing the other is not one context at all. */
export class TwoDifferentContexts extends Component {
  theme = this.use(ThemeConsumer);
  size = this.use(SizeProvider, () => ({ size: "l" }));
  render() {
    return <p>two contexts</p>;
  }
}

/**
 * A pair the rule cannot resolve to binding elements, so it says nothing.
 *
 * `createContext` is called and held whole, and the halves are reached by index. Nothing here proves
 * which element is which — the rule going quiet is the contract, not a gap.
 */
const pair = createContext({ color: "slate" }, { label: "Held" });
export class ReachedByIndex extends Component {
  outer = this.use(pair[1]);
  own = this.use(pair[0], () => ({ color: "amber" }));
  render() {
    return <p>by index</p>;
  }
}

/** ✗ Two Providers of one context on one component — core throws on this (RMD056). */
export class ProvidesTwice extends Component {
  base = this.use(ThemeProvider, () => ({ color: "slate" }));
  accent = this.use(ThemeProvider, () => ({ color: "amber" }));
  render() {
    return <p>twice</p>;
  }
}

/** ✗ Renamed, and still one context — the pair is known by where it was declared. */
export class ProvidesTwiceRenamed extends Component {
  one = this.use(SizeProvider, () => ({ size: "m" }));
  two = this.use(Publishes, () => ({ color: "rose" }));
  three = this.use(ThemeProvider, () => ({ color: "amber" }));
  render() {
    return <p>renamed twice</p>;
  }
}

/** Two CONSUMERS of one context is harmless — a consumer reads and publishes nothing. */
export class ConsumesTwice extends Component {
  a = this.use(ThemeConsumer);
  b = this.use(Reads);
  render() {
    return <p>consumes twice</p>;
  }
}

/**
 * A base and its subclass are ONE component: field initialisers run base-first on one instance.
 * Core throws `RMD056` for the pair below and reports `RMD057` for the one after it — measured —
 * while this rule read a single class body and said nothing about either.
 */
export class ProvidesOnABase extends Component {
  base = this.use(ThemeProvider, () => ({ color: "slate" }));
  render() {
    return <p>provider on a base</p>;
  }
}

/** ✗ The base publishes Theme and so does this: two Providers on one object. */
export class ProvidesAgain extends ProvidesOnABase {
  accent = this.use(ThemeProvider, () => ({ color: "amber" }));
}

/** ✓ A DIFFERENT context on the subclass is two channels, not two of one. */
export class ProvidesAnother extends ProvidesOnABase {
  size = this.use(SizeProvider, () => ({ size: "m" }));
}

export class ConsumesOnABase extends Component {
  outer = this.use(ThemeConsumer);
  render() {
    return <p>consumer on a base</p>;
  }
}

/** ✗ The consumer is on the base, so it resolves before this provider exists. */
export class ProvidesUnderIt extends ConsumesOnABase {
  own = this.use(ThemeProvider, () => ({ color: "amber" }));
}

/** ✓ The other order across the chain: the base provides, this consumes. */
export class ProvidesThenConsumes extends ProvidesOnABase {
  reads = this.use(ThemeConsumer);
}

/** ✗ BOTH halves on the base — the base's own pass reports it. Does a subclass report it again? */
export class BothOnTheBase extends Component {
  base = this.use(ThemeProvider, () => ({ color: "slate" }));
  second = this.use(ThemeProvider, () => ({ color: "amber" }));
  render() {
    return <p>both on the base</p>;
  }
}

export class InheritsBoth extends BothOnTheBase {}

/** The same question for the consumer-first pair. */
export class ConsumerFirstOnTheBase extends Component {
  outer = this.use(ThemeConsumer);
  own = this.use(ThemeProvider, () => ({ color: "amber" }));
  render() {
    return <p>consumer first on the base</p>;
  }
}

export class InheritsTheOrder extends ConsumerFirstOnTheBase {}

export class App extends Component {
  render() {
    return (
      <main>
        <ProvidesTwiceThroughALocal />
        <ConsumerFirst />
        <WithAFieldBetween />
        <RenamedBindings />
        <ProviderFirst />
        <OnlyAConsumer />
        <OnlyAProvider />
        <TwoDifferentContexts />
        <ReachedByIndex />
        <ProvidesTwice />
        <ProvidesTwiceRenamed />
        <ConsumesTwice />
        <ProvidesAgain />
        <ProvidesAnother />
        <ProvidesUnderIt />
        <ProvidesThenConsumes />
        <InheritsBoth />
        <InheritsTheOrder />
      </main>
    );
  }
}

bootstrap(<App />, null);

// Written last, so that no line above it moves: two tests name lines in this file.
import * as core from "@ramonda/core";

/** A pair built through `core.createContext`, a namespace's property, is a pair too. */
const [NsProvider, NsConsumer] = core.createContext({ n: 0 }, { label: "Namespaced" });

/** ✗ The consumer resolves before this component's own provider exists. */
export class NamespacedPair extends Component {
  reads = this.use(NsConsumer);
  writes = this.use(NsProvider, () => ({ n: 1 }));
  render() {
    return <p>namespaced pair</p>;
  }
}

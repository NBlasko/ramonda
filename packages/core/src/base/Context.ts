import { createId } from "../helpers/createId";
import { CONTEXT_READS, STABLE_PROPS } from "../helpers/constants";
import { GLOBAL_RUNTIME, type Runtime, HOOK_RUNTIME, addTo, contextToWrite } from "../core/runtime";
import { attach, detach } from "../helpers/constants";
import { Hook } from "./Hook";
import type { State } from "../reactivity/State";
import type { BaseHook } from "../types/HookTypes";
import { diagnose } from "../debug/diagnostics";
import { assertStablePropKeys } from "../debug/validateDecorator";
import { hasContextConsumer, recordContextConsumer, reportConsumedAboveProvider } from "../debug/contextPairing";

const CHANNEL = Symbol("channel");

/** One closure for all the keys a consumer reads, made when it reads its first. */
function letGoOnDestroy(owner: Runtime, subscribed: Map<string, State<unknown>>): void {
  addTo(owner, "clearReactives", () => {
    for (const signal of subscribed.values()) signal[detach](owner.id);
  });
}

/**
 * Internal payload published on a component's runtime context. It hands out one
 * reactive signal per context key, created lazily on first access.
 */
interface ContextChannel {
  getSignal(key: string): State<unknown> | undefined;
}

/**
 * The `T` is the context's own value type, so `stableProps` can be checked against its keys. It
 * defaults to a permissive record for the sake of anybody who writes the type bare — `let o:
 * ContextOptions` — which is why the default is not `object`: `keyof object` is `never`, and that
 * would make the bare spelling refuse every name.
 */
export interface ContextOptions<T extends object = Record<string, unknown>> {
  /**
   * Display name for devtools. The framework cannot see the names you
   * destructure into (`ThemeProvider`/`ThemeConsumer` exist only at the call
   * site), so without this every context shows up as `Provider`/`Consumer`.
   * Set it and they become `<label>Provider` / `<label>Consumer`.
   * Purely cosmetic and DEV-only — stripped from production builds.
   */
  label?: string;
  /**
   * Says whether the default value is a REAL ANSWER or a stand-in for something missing.
   * Default `false`: a stand-in — so a consumer mounted with no Provider above it is a
   * fault, and it is reported (`RMD003`) the moment the consumer is constructed.
   *
   * Set it to `true` when "nobody provided this" is a legitimate arrangement and the
   * default describes it. The router's `params` context is the example: a nav bar beside
   * the outlet has no matched route above it, so `{}` params is the correct answer there,
   * not a missing provider.
   *
   * The decision belongs here, with the context's author, and is made once — the author is
   * the one who knows what the default means. Consumers say nothing extra either way.
   *
   * DEV-only, like every diagnostic: it changes what is reported, never what is read.
   */
  optional?: boolean;
  /**
   * Says whether TWO of these may sit on one path.
   *
   * Default `false`: nesting is ordinary, and the nearest Provider wins. A theme override inside a
   * panel and a form inside a form are both correct, and shadowing is how they work.
   *
   * Set it to `true` when a second one on the same path is a fault rather than an override — the
   * router's route context is the example: two Routers both listen to `popstate` and both write
   * history, so the second is a conflict and not a narrower scope. `@ramonda/check` reports it
   * before anything renders, on every path the source can produce, including the branch nobody
   * clicked.
   *
   * A declaration, not behaviour, like `label`: the runtime reads neither, and it changes what is
   * REPORTED rather than what is read.
   */
  single?: boolean;
  /**
   * Names the keys that are **values** rather than references — so the framework hands back one
   * identity for as long as their contents are equal, and a consumer of that key is not woken by a
   * literal that was merely rebuilt.
   *
   *     const [ConfProvider, ConfConsumer] = createContext(
   *       { conf: { dense: false }, tick: 0 },
   *       { stableProps: ["conf"] },
   *     );
   *
   * Measured in `ContextValueIdentity.test.tsx`: a consumer reading only `conf`, while a DIFFERENT
   * key of the same provider moves three times, renders four times without this and once with it.
   * A key that really changes still arrives — this is a comparison, not a freeze.
   *
   * Behaviour, unlike `label`, `optional` and `single`: it changes what the runtime hands a
   * consumer, in every build.
   *
   * This is the same declaration `@StableProps` makes on a class, said where the context is
   * created. It belongs here because whether a key is a value or an identity is the context
   * author's knowledge, and because this end knows the context's keys: a name that is not one of
   * `defaultValue`'s is refused, which a decorator on a class cannot see.
   *
   * Functions are not covered, as with the decorator: two closures with the same body are not equal
   * by any comparison that is safe to make, so a listed function key is left exactly as it came.
   */
  stableProps?: readonly (keyof T & string)[];
}

/**
 * What to call the component in a context diagnostic — its name, or `""` when there is none.
 *
 * Two different absences arrive here as the same empty string, and both read better with the
 * subject dropped than with a placeholder standing in for it:
 *
 * - In PRODUCTION there is no `holder` at all. It is the DEV-only twin of `runtime.owner`, and
 *   RMD056's **throw** is the one report on this page that survives the prod build — so it has no
 *   name to print and says "this component" instead.
 * - In DEV the holder is always there. Planted, to be sure of it rather than to assume: a throw on
 *   `!owner.holder` here passes all 1443 tests, and an unconditional throw in its place fails four
 *   of them — so the plant was reached rather than merely quiet. Re-measured after `createContext`
 *   grew its `stableProps` option, because a clean merge is not a checked one. What
 *   is still empty is `constructor.name` for a class expression assigned to nothing, which a
 *   factory or a test really can produce — and measured, that used to print
 *   `[RMD056]  mounts ThemeProvider twice`, with the subject missing and a double space where it
 *   had been.
 *
 * Which is why every use below is `||` and not `??`: an empty name is the same question as an
 * absent one. `helpers/utils.ts`'s `displayName` cannot serve here — it answers "Unknown", and
 * these messages branch on not knowing rather than printing a stand-in.
 */
function holderName(owner: Runtime): string {
  return (owner.holder as { constructor: { name: string } } | undefined)?.constructor.name ?? "";
}

/**
 * Creates a context as a pair of hooks:
 *
 *   const [ThemeProvider, ThemeConsumer] = createContext({ color: "default" });
 *
 * Optionally label it for devtools:
 *
 *   const [ThemeProvider, ThemeConsumer] = createContext(
 *     { color: "default" },
 *     { label: "Theme" },
 *   ); // → "ThemeProvider" / "ThemeConsumer" in devtools
 *
 * A consumer mounted with no Provider above it falls back to `defaultValue` and is reported
 * as `RMD003` when it mounts. If the default is a real answer rather than a stand-in, say so
 * once, here — `{ optional: true }` — and the report stops.
 *
 * The Provider is a hook used inside a component. It publishes a per-key signal
 * channel onto that component's runtime context, which every descendant
 * inherits (context objects are prototype-chained per component). So the value
 * is readable by the providing component AND its children:
 *
 *   class Panel extends Component {
 *     theme = this.use(ThemeProvider, () => ({ color: this.color })); // provide + read
 *     render() { return <div>{this.theme.color}</div>; }
 *   }
 *   class Child extends Component {
 *     theme = this.use(ThemeConsumer); // read (any descendant)
 *   }
 *
 * Performance model: the channel exposes the provider's own option signals as
 * the single source of truth — one signal per property, created lazily. A
 * consumer subscribes to the exact key it reads, so a change to one property
 * only wakes consumers of THAT property (true fine-grained). No whole-object
 * State, no sync effect — which also keeps it clean for SSR/hydration.
 *
 * The Provider is a hook rather than a component because it puts nothing on the
 * page: it holds state for a subtree and has no element of its own, which is what
 * a hook is for. Written as a component it would be a tag that draws nothing, and
 * a reader would have to know it was there to know where the scope begins.
 */
export function createContext<T extends object>(
  defaultValue: T,
  options?: ContextOptions<T>,
): readonly [
  new (owner: Runtime, options: T) => BaseHook<T> & Readonly<T>,
  new (owner: Runtime) => BaseHook<undefined> & T,
] {
  // Unique id of this specific context (e.g. 101).
  const contextId = createId();
  const contextKeys = Object.keys(defaultValue);

  const ownReaders = contextKeys.map((key) => ({
    get(this: { props: Record<string, unknown> }) {
      return this.props[key];
    },
    enumerable: true,
    configurable: true,
  }));

  class Provider extends Hook<Record<string, unknown>> {
    constructor(owner: Runtime, options: T) {
      super(owner, options as Record<string, unknown>);

      // Publish a per-key signal channel. The signals ARE the provider's own
      // option signals (lazy, single source of truth): kept current by the
      // hook's option update path, so there is nothing to re-publish.
      const channel: ContextChannel = {
        getSignal: (key) => {
          const hookRuntime = this[HOOK_RUNTIME];
          const signals = hookRuntime.propsSignals;
          const existing = signals[key];
          if (existing) return existing;

          // A key this provider does not supply gets NO signal, so the consumer
          // falls back to the default declared in createContext. Reading it
          // through the proxy would create a signal holding `undefined` and the
          // default would never be reached — the fallback below was dead code,
          // and a consumer measured `undefined` where its declared default was
          // meant. An explicitly provided `undefined` still wins, because the
          // key IS present.
          const raw = hookRuntime.rawProps;
          if (!raw || !(key in raw)) return undefined;

          // Reading through the options proxy lazily creates the signal.
          void this.props[key];
          return signals[key];
        },
      };
      /**
       * ONE Provider of a context per component. A second is refused.
       *
       * ## Why this is an invariant rather than an option
       *
       * A component has one context object and a key on it holds one value, so a second publish
       * REPLACES the first — and every descendant then reads the second whichever half of the tree
       * it is in, while the component itself can still read both through its own hooks. That is the
       * shape of the fault: it looks correct from the one place that made it.
       *
       * There is no reading of two the framework could honour, and nothing for an author to declare.
       * `ContextOptions.single` is a different axis: it says whether NESTING is a fault — two on one
       * path, on different components — and a context that welcomes nesting (a theme, a form) is
       * still broken by two on one component. So this needs no option and takes none.
       *
       * Splitting the keys between two Providers is not the way out either, and the types already
       * close it: a Provider takes `options: T` whole, so the second cannot supply half. It would
       * replace the channel and the first half would fall back to the default.
       *
       * ## Why it THROWS, in every build
       *
       * Like a write to props (RMD004, RMD015) and a plain-object props bag (RMD055): the
       * alternative is a shipped bundle serving a value nobody chose, silently, to whichever
       * descendant asked. A DEV-only report leaves production doing exactly that. The throw sits
       * outside `if (__DEV__)` so behaviour cannot differ between builds, and the report inside only
       * explains it.
       *
       * ## What to write instead
       *
       * Put each Provider on its own component and hand it the subtree it is for:
       *
       * ```tsx
       * class FormScope extends Component<{ children?: RamondaNode }> {
       *   private form = this.use(Form, () => ({ … }));
       *   render() { return this.props.children; }
       * }
       * ```
       *
       * Measured: a child passed as `children` inherits the WRAPPER's context, not the context of
       * whoever wrote the JSX — because a context object is created from the component that RENDERS
       * a node. So two of those side by side are two independent scopes, and a consumer inside each
       * finds its own with nothing passed down.
       */
      if (owner.ownsContext && Object.hasOwn(owner.context, contextId)) {
        const holder = holderName(owner);
        const owning = holder || "this component";
        if (__DEV__) {
          diagnose(
            "RMD056",
            `${contextId}:${holder || "?"}`,
            `${holder ? `<${holder} /> ` : ""}uses ${Provider.name} twice, and the second would replace ` +
              `the first for every descendant.`,
            { keys: contextKeys.join(", ") },
          );
        }
        throw new Error(
          `[RMD056] ${owning} mounts ${Provider.name} twice. A component publishes a context on ONE ` +
            `object, so the second replaces the first and every descendant reads the second whichever ` +
            `part of the tree it is in — while ${owning} can still read both, which is what makes the ` +
            `mistake invisible from here. Put each ${Provider.name} on its own component and give it ` +
            `the subtree it is for: a component that renders \`this.props.children\` scopes the ` +
            `context to what is inside it, so two of them side by side are two independent scopes.`,
        );
      }

      if (__DEV__) {
        // RMD057, the other direction: a consumer of this context was constructed on this component
        // BEFORE the provider, so it resolved the channel from above and this publish will never
        // reach it. See `debug/contextPairing.ts`.
        if (hasContextConsumer(owner, contextId)) {
          reportConsumedAboveProvider(contextId, holderName(owner), Provider.name, Consumer.name);
        }
      }

      contextToWrite(owner)[contextId] = channel;

      // Reactive reader for the providing component. It reads the options
      // directly — always fresh before render — so the providing component
      // never double-renders when reading its own provided value.
      for (let i = 0; i < contextKeys.length; i++) Object.defineProperty(this, contextKeys[i], ownReaders[i]);
    }
  }

  /**
   * `stableProps`, applied to the Provider the same way `@StableProps` applies to a class — because
   * it IS the same declaration, and the diff and the hook prop path must not have two answers to
   * look up. Written with `defineProperty` rather than assignment for the same reason the decorator
   * does: the list is not something an app may reach in and change afterwards.
   *
   * Outside `__DEV__`, unlike `label`, `optional` and `single`: those change what is REPORTED, and
   * this changes what a consumer is handed. A production build that compared differently from the
   * development one would be the worst kind of difference — the fault appears only where it cannot
   * be read.
   */
  if (options?.stableProps !== undefined) {
    if (__DEV__) {
      assertStablePropKeys(options.stableProps as readonly string[], {
        named: "stableProps",
        example: 'createContext(defaults, { stableProps: ["key"] })',
      });

      /**
       * A name that is not one of the context's own keys, which is the check the DECORATOR cannot
       * make. A context's keys are `defaultValue`'s keys — a Provider prop outside them is never
       * published and no consumer can read it — so this end knows the whole set, while a decorator
       * on a class only knows the type it was given. Types close this in TypeScript; this closes it
       * for a caller who has none, and it is the reason the declaration belongs here.
       */
      for (const key of options.stableProps) {
        if (!contextKeys.includes(key)) {
          throw new Error(
            `[Ramonda] createContext was given stableProps: ["${key}"], but "${key}" is not a key of ` +
              `this context. Its keys come from the default value: ${contextKeys.join(", ") || "(none)"}. ` +
              `A key outside that set is never published, so no consumer could read it.`,
          );
        }
      }
    }

    Object.defineProperty(Provider, STABLE_PROPS, {
      value: [...new Set(options.stableProps)],
      writable: false,
      enumerable: false,
      configurable: true,
    });
  }

  /** One getter for each key, for every consumer: own and enumerable on each, so a consumer can be spread. */
  const readers = contextKeys.map((key) => ({
    get(this: Consumer) {
      // No provider up the tree → fall back to the static default. Silent: the missing
      // provider was already reported above, at mount.
      const channel = this[CHANNEL];
      if (!channel) return (defaultValue as Record<string, unknown>)[key];

      // What is fine-grained here, precisely: the SUBSCRIPTION, not the
      // depth. Attaching a listener on read is the same mechanism signals
      // always used. What changed is that a context is no longer one State
      // over the whole value — `getSignal` hands out one signal PER KEY,
      // so a consumer that read `theme.color` is not woken by a change to
      // `theme.width`. Previously any key woke every consumer.
      //
      // It is NOT deep. `State` holds no proxy: if a key's value is an
      // object, mutating inside it notifies nobody. Replace the value, or
      // put the nested part behind its own key or @compute.
      const signal = channel.getSignal(key);
      if (!signal) {
        return (defaultValue as Record<string, unknown>)[key];
      }

      // Subscribe once per key. Because signals are per-key, this
      // consumer re-renders only when THIS key actually changes.
      if (this._subscribed?.has(key) !== true) {
        const owner = this[GLOBAL_RUNTIME];
        // Detached when the consumer's component unmounts: registered with the first, for all of them.
        if (this._subscribed === undefined) {
          this._subscribed = new Map();
          letGoOnDestroy(owner, this._subscribed);
        }
        this._subscribed.set(key, signal);

        // Under the component's own id, as its own signals: its render, which asks whether it is told
        // already, does not listen to this one again.
        signal[attach]({ id: owner.id, onChange: owner });
      }

      return signal.get();
    },
    enumerable: true,
    configurable: true,
  }));

  class Consumer extends Hook {
    /** @internal */
    _subscribed: Map<string, State<unknown>> | undefined = undefined;
    /** The provider's signals, or nothing with no provider above: every key is then the default. */
    declare [CHANNEL]?: ContextChannel;

    constructor(owner: Runtime) {
      super(owner, undefined);
      const channel = owner.context[contextId] as ContextChannel | undefined;

      if (__DEV__) {
        /**
         * Reported HERE, at construction — which is the moment the owning component mounts —
         * and not on the first read.
         *
         * The answer is already in hand: `channel` is undefined exactly when no Provider
         * published above, and this lookup happens ONCE, so a Provider that publishes later
         * is not seen by this consumer either. Waiting for a read gave the same answer later,
         * and for a value read only down a branch nobody clicked, never at all — which is the
         * whole fault: a page that renders, fills in the default, and looks fine.
         *
         * Nothing is declared at the call site to make this work. The consumer already says
         * which context it needs by being that context's consumer; asking the app to repeat
         * it would be asking for something the framework can see.
         *
         * A context whose default is a real answer opts out with `optional` — see
         * ContextOptions. Deduped per context + owning component, so each site says it once.
         */
        if (!channel && options?.optional !== true) {
          const holder = holderName(owner);
          diagnose(
            "RMD003",
            `${contextId}:${holder || "?"}`,
            `${holder ? `<${holder} /> mounts ` : ""}${Consumer.name} with no Provider on any ancestor, ` +
              `so every key it reads gets the default below.`,
            defaultValue,
          );
        }

        /**
         * Recorded so the PROVIDER can report RMD057 if one is published on this component after
         * this line — see `debug/contextPairing.ts`. Nothing is reported from here: a consumer that
         * finds this component's own publish already in place is the provide-then-use arrangement,
         * which is what a component mounting a client and then querying with it does.
         */
        recordContextConsumer(owner, contextId);
      }

      if (channel !== undefined) this[CHANNEL] = channel;
      for (let i = 0; i < contextKeys.length; i++) Object.defineProperty(this, contextKeys[i], readers[i]);
    }
  }

  if (__DEV__) {
    const label = options?.label;
    if (label) {
      Object.defineProperty(Provider, "name", { value: `${label}Provider` });
      Object.defineProperty(Consumer, "name", { value: `${label}Consumer` });
    }

    /**
     * What devtools shows for a consumer, and why the consumer has to be the one to say it.
     *
     * A consumer has no state and no props: every value it exposes is an accessor over the
     * provider's signals. So it used to appear in the panel as a node with nothing in it — the
     * emptiest thing in the tree being the hook whose entire job is reading.
     *
     * The panel cannot fix that by reading the accessors, because READING IS SUBSCRIBING: the
     * getter attaches a listener on first read, so a panel walking all the keys would widen what
     * the owning component re-renders on. Inspecting must not change behaviour, and here the
     * ordinary read does.
     *
     * So only the already-subscribed keys are read — for those the getter's subscribe branch is a
     * no-op, and `State.get()` registers nothing outside an effect or tracker, which is where the
     * inspector runs. The rest are named rather than valued, which is worth seeing on its own: it
     * is the fine-grained subscription made visible, the difference between "this consumer wakes on
     * `color`" and "on anything in the theme".
     */
    /**
     * Stands in for a key this consumer has never read. Not `undefined`, which would claim the
     * provider supplies nothing — and not the value either, because fetching it would subscribe.
     *
     * Declared INSIDE the guard rather than beside it. At module scope it would be a live string in
     * every build and its removal would depend on the bundler noticing that its only reader was
     * eliminated with the block — the same DCE the diagnostics already lean on, but with no reason
     * to. Nothing that only development needs should have to be dead-code-eliminated when it can
     * simply not exist.
     */
    const NOT_READ = "— not read by this consumer";

    Object.defineProperty(Consumer.prototype, CONTEXT_READS, {
      value(this: InstanceType<typeof Consumer>): Record<string, unknown> {
        const reads: Record<string, unknown> = {};
        for (const key of contextKeys) {
          reads[key] = this._subscribed?.has(key) ? (this as unknown as Record<string, unknown>)[key] : NOT_READ;
        }
        return reads;
      },
    });
  }

  return [Provider, Consumer] as unknown as readonly [
    new (owner: Runtime, options: T) => BaseHook<T> & Readonly<T>,
    new (owner: Runtime) => BaseHook<undefined> & T,
  ];
}

import type { BaseHook, HookMeta, HookProps, LiteralProps, PropsFactory } from "../types/HookTypes";
import { displayName } from "../helpers/utils";
import type { PROPS_TYPE } from "../types/HookTypes";
import { PropsTarget } from "./propsTarget";
import { useCommon } from "../helpers/common";
import type { HookClassKind } from "../types/commonTypes";
import { createHookRuntime, HOOK_RUNTIME, type HookRuntime, type Runtime, GLOBAL_RUNTIME } from "../core/runtime";
import { State } from "../reactivity/State";
import { reportHookPropWrite } from "../debug/renderPhase";
import { recordDefinition } from "../debug/sourceLocation";
import { bindInstanceMethods } from "../helpers/bindMethods";

/** One handler for the props of every hook, as `Component` has one for every component. */
const propsHandler: ProxyHandler<object> = {
  get(target, key: string) {
    const hook = PropsTarget.holderOf<Hook<HookProps>>(target);
    const hookRuntime = hook[HOOK_RUNTIME];
    let sig = hookRuntime?.propsSignals[key];

    if (!sig) {
      const runtime = hook[GLOBAL_RUNTIME];
      // No assertion: `rawProps` is typed as always present, because
      // createHookRuntime normalises a missing bag to `{}`.
      const value = hookRuntime.rawProps[key];

      sig = State.heardBy(value, runtime.id, runtime);
      hookRuntime.propsSignals[key] = sig;
    }

    return sig.get();
  },
  set(target, key: string | symbol) {
    const hook = PropsTarget.holderOf<Hook<HookProps>>(target);
    // Props are read-only. Without this trap the write vanished without a
    // trace: it landed on the empty proxy target, the get trap kept serving
    // the signal, so reading the value back showed the OLD one and nothing
    // ever said the assignment had been dropped.
    //
    // Throws in every build, exactly like a write to a component's props
    // (RMD004) — one rule for read-only inputs, not two. The DEV diagnostic
    // below only explains the throw; it is not what stops the write, so
    // behaviour does not differ between builds.
    if (__DEV__) {
      reportHookPropWrite(hook, String(key));
    }
    throw new TypeError(
      `[RMD015] Cannot assign to \`props.${String(key)}\` in <${displayName(
        hook,
      )} /> — a hook's props are read-only and owned by the caller of this.use(). Copy it into @state, or take a callback prop and ask the owner to change it.`,
    );
  },
};

export abstract class Hook<R extends HookProps = undefined> implements BaseHook<R> {
  [GLOBAL_RUNTIME]: Runtime;
  [HOOK_RUNTIME]: HookRuntime;
  protected props: R;

  /**
   * Type-only: carries `R` where a conditional type can read it, because `props` is
   * protected and therefore structurally invisible. `declare` means nothing is emitted.
   * See `PROPS_TYPE`.
   */
  declare readonly [PROPS_TYPE]?: R;

  constructor(runtime: Runtime, initialProps: R) {
    if (__DEV__) recordDefinition(this);

    this[GLOBAL_RUNTIME] = runtime;
    this[HOOK_RUNTIME] = createHookRuntime(initialProps);

    this.props = new Proxy(new PropsTarget({}, this), propsHandler) as R;

    bindInstanceMethods(this, Hook.prototype);
  }

  /**
   * A hook, optionally with props, optionally with metadata ABOUT this use.
   *
   * The third argument is not passed to the hook; it is what a `use()` says about the hook to the
   * tools looking at it — see `HookMeta`. Separate from the props because a hook's props belong to
   * whoever wrote it, and a framework word reserved in there collides with a real one eventually.
   *
   * ```tsx
   * private signup = this.use(Form<typeof schema>, () => ({ schema, defaultValues, onSubmit }), { label: "Sign Up" });
   * private timer = this.use(Poll, undefined, { label: "prices" });
   * ```
   *
   * Props are a CALLBACK, never an object — an object literal is evaluated once, while this owner
   * is constructed, so it can only ever carry what was true then (RMD055). A callback that reads no
   * signal is called once too, so nothing is paid for saying it this way.
   *
   * A propless hook needs the `undefined` placeholder, and that is deliberate: a second overload
   * taking metadata in the props position would be ambiguous, since `{ label: "…" }` is a perfectly
   * good props bag for some hook somewhere.
   */
  protected use<T extends BaseHook<undefined>>(
    hook: HookClassKind<T, undefined>,
    props?: undefined,
    meta?: HookMeta,
  ): T;
  protected use<
    T extends BaseHook<Q>,
    Q extends LiteralProps<Q, V>,
    S extends this = this,
    V extends string | number | boolean = string | number | boolean,
  >(hook: HookClassKind<T, Q>, props: PropsFactory<Q, S>, meta?: HookMeta): T;
  protected use<T extends BaseHook<Q>, Q extends HookProps>(
    hook: HookClassKind<T, Q>,
    props?: PropsFactory<Q, never>,
    meta?: HookMeta,
  ): T {
    return useCommon(this, hook, props, meta);
  }
}

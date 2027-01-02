/** A constructor that hands back the object it is given, so a subclass's private field lands on that object. */
class OnTheGiven {
  constructor(given: object) {
    // biome-ignore lint/correctness/noConstructorReturn: returning `given` is the point — see `PropsTarget`.
    return given;
  }
}

/**
 * What a props proxy stands in front of: a PLAIN object, carrying the component or the hook it
 * belongs to in a private field.
 *
 * Plain, so it answers every reflection as `{}` did — `Object.keys`, `Reflect.ownKeys`, `in`, and its
 * prototype, `Object.prototype` — with no trap to say so. A trap cannot: once the props are frozen,
 * sealed or made non-extensible (a deep freeze, immer's auto-freeze), a proxy must report its target's
 * real prototype, and a class instance as the target with a trap answering `Object.prototype` threw a
 * `TypeError` there — measured. The private field is invisible to all of it, and `new PropsTarget({},
 * holder)` puts it on the `{}` through `OnTheGiven`.
 */
export class PropsTarget extends OnTheGiven {
  readonly #holder: object;
  constructor(given: object, holder: object) {
    super(given);
    this.#holder = holder;
  }
  /** The component or hook these props are of. The caller's handler serves one kind, so it says which. */
  static holderOf<T extends object>(target: object): T {
    return (target as PropsTarget).#holder as T;
  }
}

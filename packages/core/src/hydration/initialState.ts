/**
 * What each serialized field's own initializer produced, remembered on the server so the serializer can leave a
 * field out of the hydration blob while it still holds that value.
 *
 * **When:** as the field is initialized — the initializer's value, not what a constructor body wrote after it: a
 * field a constructor sets differently on each side (`this.at = Date.now()`) has to reach the client. **Where:**
 * on the server only. Nothing but the server's serializer reads the record, so a client makes none. A field cannot
 * ask its component which side it is on — that is set once the component is constructed — so whoever constructs
 * on the server says so here for the duration: a component built on the server, and a hook a server component makes
 * at any time. **How:** in a WeakMap, not on the instance — a hook may freeze itself in its constructor.
 *
 * Only a PRIMITIVE is remembered, and the reason is correctness rather than thrift: an in-place mutation keeps the
 * very object the initializer produced, so an identity test on an object would call a filled array untouched and
 * hand the client an empty one. Measured — `this.rows.push(…)` reaches the blob today, RMD005 and all. A primitive
 * has no in-place to mutate.
 */
const records = new WeakMap<object, Record<string, unknown>>();

/** Whether what is being constructed right now is constructed on the server. */
let onServer = false;

/** Says that what is constructed from now on is — or is not — on the server; returns what was said before. */
export function constructingOnServer(server: boolean): boolean {
  const before = onServer;
  onServer = server;
  return before;
}

/** Remembers a serialized field's initializer value, when it is a primitive and this is the server. */
export function rememberInitial(instance: object, key: string, value: unknown): void {
  if (!onServer) return;
  if (value !== null && (typeof value === "object" || typeof value === "function")) return;
  let record = records.get(instance);
  if (record === undefined) records.set(instance, (record = {}));
  record[key] = value;
}

/** What `rememberInitial` remembered for an instance, if anything. */
export function initialValuesOf(instance: object): Record<string, unknown> | undefined {
  return records.get(instance);
}

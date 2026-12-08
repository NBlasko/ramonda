import { expect, test, vi } from "vitest";

/**
 * Two copies of core in one build read the same identities: the marker is a registry symbol, and so is the place
 * the stores of identity are kept — the identities of frozen items, and which identities a pairing guessed.
 */
test("a second copy of core reads a frozen item's identity, and a guess, as the first copy wrote them", async () => {
  const first = await import("../helpers/itemIdentity");
  vi.resetModules();
  const second = await import("../helpers/itemIdentity");
  expect(second.identityOf).not.toBe(first.identityOf);

  const frozen = Object.freeze({ id: 1 });
  first.stampIdentity(frozen, "f-frozen");
  expect(second.identityOf(frozen)).toBe("f-frozen");

  const before = [{ id: 1, title: "a" }];
  first.stampIdentity(before[0], "f-row");
  const next = [{ id: 1, title: "a" }];
  first.carryIdentity(before, next, () => "f-row");
  expect({ identity: second.identityOf(next[0]), given: second.givenIdentityOf(next[0]) }).toEqual({
    identity: "f-row",
    given: undefined,
  });
});

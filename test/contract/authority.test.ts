import { expect, test } from "bun:test";
import type { AuthorityPort, Environment, TrustedScope } from "rp-harness/contract";
import { digest, inventory, sameScope, validBasis, withAuthority } from "../../src/harness/authority";

const path = { space: "s", epoch: "e", branch: "b" };
const grant = { space: "s", kind: "grant", id: "g", rev: "v", digest: "d" };
const owner = { user: "u", principal: "p", host: "h", generation: "1", grant };
const scope: TrustedScope = { ...owner, chat: undefined, path };

test("the additive port takes no credentials from a target and absent capability is closed", async () => {
  const args: Parameters<AuthorityPort["acquire"]> = [];
  expect(args.length).toBe(0);
  const env = { id: "h" } as Environment;
  expect(inventory(env, owner)).toBe("forbidden");
  await expect(withAuthority(env, scope, { kind: "summary", target: grant }, async () => true)).rejects.toThrow();
});

test("strict canonical identity distinguishes unscoped requests, changes and incomplete predicates", () => {
  expect(digest({ path, grant })).toBe(digest({ grant, path }));
  expect(() => digest({ invalid: NaN })).toThrow();
  expect(sameScope(scope, { ...scope })).toBe(true);
  const missing = { ...scope };
  Reflect.deleteProperty(missing, "chat");
  expect(sameScope(scope, missing)).toBe(false);
  expect(sameScope(scope, { ...scope, grant: { ...grant, rev: "changed" } })).toBe(false);
  const predicate = { scope: path, collection: grant, query: grant, visibility: grant };
  const basis = { scope: path, sources: [], contracts: [], reads: [predicate] };
  expect(validBasis(scope, basis)).toBe(true);
  expect(validBasis(scope, { ...basis, reads: [{ ...predicate, visibility: { ...grant, space: "else" } }] })).toBe(false);
});

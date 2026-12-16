import { expect, test } from "bun:test";
import type { AuthorityPort, ContractFacet, ContractGrant, ContractRegistration, Environment, Harness, HostTool,
  ProducerCall, ProducerPlan, ProducerPort, ProducerRecord, ReplyPermit, ReplyRequest, ToolCtx, TrustedScope,
  WindowDirectoryEntry, WindowMember, WindowPlan, WindowRight, WindowTarget } from "rp-harness/contract";
import { digest, inventory, sameScope, validBasis, withAuthority } from "../../src/harness/authority";

// The public producer is sufficient to type the host. Its callbacks and
// custody stay outside tool arguments, tool context and the harness API.
type Assert<T extends true> = T;
type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Producer = Assert<Exact<NonNullable<AuthorityPort["producer"]>, ProducerPort>>;
type OptionalInput = Assert<Exact<Pick<ProducerPort, "contractTools">, { readonly contractTools?: ContractFacet }>>;
type LiveGrant = Assert<Exact<ReturnType<ContractFacet["current"]>, ContractGrant | undefined>>;
type RecordInput = Assert<Exact<ReturnType<ProducerPort["record"]>, ProducerRecord | undefined>>;
type Authorize = Assert<Exact<Parameters<ProducerPort["authorize"]>[0], ProducerCall>>;
type Plan = Assert<Exact<Awaited<ReturnType<ProducerPort["authorize"]>>, ProducerPlan | undefined>>;
type NoWriter = Assert<Extract<keyof ContractGrant, "seat" | "tx" | "cursorKey" | "release" | "held" | "confirmed"> extends never ? true : false>;
type NoAmbient = Assert<Extract<keyof ToolCtx | keyof Harness | keyof HostTool, "producer" | "contractTools"> extends never ? true : false>;
type Complete = Assert<Omit<ContractRegistration["policy"], "window_write"> extends ContractRegistration["policy"] ? false : true>;
type ExactWindow = Assert<Omit<WindowPlan, "expected"> extends WindowPlan ? false : true>;
type ExactReply = Assert<Omit<ReplyRequest, "order"> extends ReplyRequest ? false : true>;
type NoPositions = Assert<Extract<keyof NonNullable<ReplyPermit["release"]>["sessions"][number], "entry" | "inbox"> extends never ? true : false>;

test("the public directory and role are data, without a writer or executor", () => {
  const target: WindowTarget = { id: "draft", name: "reply", life: "turn", membership: "m1", access: "a1", state: "active" };
  const members: WindowMember[] = [{ who: "@keeper", as: "owner" }];
  const rights: WindowRight[] = ["create", "read", "revise", "release"];
  const entry: WindowDirectoryEntry = { target, aliases: [], children: [], members, rights };
  expect(JSON.parse(JSON.stringify(entry))).toEqual(entry);
});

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

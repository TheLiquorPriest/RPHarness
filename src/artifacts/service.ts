// §5.contracts. Assemble the two public APIs and the private Pi commit hooks separately.
import type { ArtifactReply, ArtifactsApi, Attestation, ContractsApi, Definition, TrustedChatScope, TrustedScope, WorkRef } from "../contract";
import { effectiveWorkflow, workflowRef } from "../files/workflows";
import { bookAt, inspect, resolve } from "./bindings";
import { definitionAt as schema, discloseResolution } from "./disclosure";
import { participants } from "./fences";
import { readers } from "./reads";
import { access, authorized, type Existing, type Options, type DataOptions, requireThat, visible } from "./store";
import { mutate, rebind } from "./writes";

export function createArtifactService(input: Options) {
  requireThat(input.cursorKey.byteLength && input.releaseAction);
  let closed = false;
  const admission = () => requireThat(!closed, "unresolved");
  const options: Options = { ...input, withAuthority(s, mode, run) {
    if (mode === "write") admission();
    return input.withAuthority(s, mode, run);
  } };
  const commits = participants(options);
  return { ...artifactApis(options, admission),
    commits: { ...commits, close() { closed = true; commits.close(); } } };
}

/** A single Pi writer has no second host participant. */
export function artifactApis(options: DataOptions, admission: () => void) {
  const { bindings, ...reads } = readers(options);
  function writers(existing?: Existing): Pick<ArtifactsApi, "create" | "revise" | "amend" | "share" | "bind" | "lock" | "sign"> &
    Pick<ContractsApi, "rebind"> {
    return {
      create: (s, i) => mutate(options, s, "create", i, existing),
      revise: (s, i) => mutate(options, s, "revise", i, existing),
      amend: (s, i) => mutate(options, s, "amend", i, existing),
      share: (s, i) => mutate(options, s, "share", i, existing),
      bind: (s, i) => mutate(options, s, "bind", i, existing),
      lock: (s, i) => mutate(options, s, "lock", i, existing) as Promise<ArtifactReply<{ attestation: Attestation & { kind: "lock" } }>>,
      sign: <D extends "approve" | "decline">(s: Parameters<ArtifactsApi["sign"]>[0], i: Parameters<ArtifactsApi["sign"]>[1] & { decision: D }) =>
        mutate(options, s, "sign", i, existing) as Promise<ArtifactReply<{ attestation: Attestation & { kind: D extends "approve" ? "approval" : "decline" } }>>,
      rebind: (s, op, expected, input) => rebind(options, s, op, expected, input, existing),
    };
  }
  const { rebind: replace, ...actions } = writers();
  const artifacts: ArtifactsApi = { ...reads, ...actions, definitionAt };
  const contracts: ContractsApi = {
    bindings,
    resolve: (s, source) => access(options, s, "read", async ctx => resolve(ctx, await options.port.registry(s), source)),
    check: (s, work, action, rev) => access(options, s, "read", async ctx =>
      (await inspect(ctx, await options.port.registry(s), work, action, rev)).check),
    rebind: replace,
  };
  async function effectiveWorkflows(s: TrustedChatScope, work?: WorkRef) {
    return access(options, s, "read", async ctx => {
      const registry = await options.port.registry(s);
      const book = work && authorized(ctx, work, "read") ? await bookAt(ctx, work) : undefined;
      const views = [];
      for (const entry of ctx.auth.workflows()) {
        const ref = workflowRef(s.path.space, entry);
        if (!visible(ctx, ref)) continue;
        const checks = [];
        if (work && book && book.resolution.source.id === ref.id) {
          for (const action of new Set(book.rows.flatMap(row => row.use?.before ?? [])))
            checks.push((await inspect(ctx, registry, work, action, book.rev)).check);
        }
        const view = effectiveWorkflow(s.path.space, entry, registry, ctx.auth, ctx.limits, checks);
        if (discloseResolution(ctx, view.resolution)) views.push(view);
      }
      return views;
    });
  }
  async function definitionAt(s: TrustedScope, id: string, rev: string): Promise<Definition> {
    return access(options, s, "read", ctx => schema(ctx, id, rev));
  }
  const inTransaction = (existing: Existing) => {
    admission();
    return writers(existing);
  };
  return { artifacts, contracts, effectiveWorkflows, definitionAt, inTransaction };
}

// A comparison for one live standing stretch. The durable fact is its
// request claim. No pointer, tool result or later prompt can enroll a lead.
import type { Message } from "@earendil-works/pi-ai";
import type { EntryId } from "@earendil-works/pi-durable";
import type { AuthorityLease, ProducerBriefing, ProducerBriefingReceipt, ProducerLeadSession, SourceMaterial } from "../contract";
import type { GivenProof } from "../agents/attachments";
import type { KeptThing, KeptWindow } from "../loop/window";
import type { RequestSpan } from "../loop/types";
import type { Windows } from "../harness/window";
import type { projectRequest } from "../durable/context";
import { WINDOW } from "../durable/edits";
import { saidDataOf } from "../durable/said";
import type { BeginRequest } from "./request";
import { bounded, check, digest, key } from "./storage";

export const leadBriefings = new WeakMap<ProducerLeadSession, LeadBriefing>();

export class LeadBriefing {
  readonly expected: ProducerBriefing;
  #frame?: { digest: string; from: number; stretch: string; message: WeakRef<Message> };
  #begun = false;
  #earlier?: { at: NonNullable<KeptThing["at"]>; line(): Promise<string> };
  readonly #agent: string;
  readonly #grant: string;
  readonly #bytes: number;
  #first?: BriefingAttempt;
  #latest?: BriefingAttempt;
  #materials?: string;
  readonly #withdrawn: string;

  constructor(expected: ProducerBriefing, private readonly lead: ProducerLeadSession, lease: AuthorityLease, withdrawn: readonly string[],
    private readonly read: () => ProducerBriefing | undefined) {
    this.#agent = key(lease.agent);
    this.#grant = key(lease.scope, lease.run);
    this.#bytes = lease.limits.bytes;
    const { pointers } = expected;
    check(lead.standing && typeof expected.name === "string" && expected.name.trim() &&
      Array.isArray(pointers) && pointers.length && pointers.length <= lease.limits.scan, "forbidden");
    const allowed = new Map(lease.basis.sources.map(r => [key(r), r]));
    const seen = new Set<string>();
    this.expected = { origin: "given", name: expected.name, pointers: pointers.map(pointer => {
      const id = key(pointer.source);
      const source = allowed.get(id);
      check(source && allowed.delete(id) && !seen.has(pointer.digest) && pointer.digest !== source.digest, "forbidden");
      seen.add(pointer.digest);
      return { source: structuredClone(source), digest: pointer.digest };
    }) };
    check(key(this.expected) === key(expected), "forbidden");
    this.#withdrawn = key(withdrawn);
  }

  current(withdrawn: readonly string[]) {
    return key(withdrawn) === this.#withdrawn;
  }

  checkSources(materials: readonly SourceMaterial[]) {
    check(this.#materials === key(materials), "stale");
  }

  stretch(stretch: string | undefined, kept: KeptWindow | undefined, windows: Windows | undefined): GivenProof {
    check(stretch && !this.#begun, "stale");
    this.#begun = true;
    const { name, pointers } = this.expected;
    const prior = kept?.things.filter(item => item.name === "given:" + name) ?? [];
    const old = prior[0];
    if (old) {
      check(windows && prior.length === 1 && old.kind === "given" && old.state === "carried" && !old.source &&
        !old.unreadable && !old.adds && old.piece?.name === name && old.piece.part === "given" &&
        old.at && old.at.hash === old.hash, "unknown");
      const fields = { name: old.name, tokens: old.tokens };
      this.#earlier = { at: { ...old.at }, line: async () => (await windows.words()).lines("replaced", fields) ?? "" };
    }
    let length = 0;
    return {
      name,
      before: reader => {
        check(key(reader) === this.#agent && key(this.read()) === key(this.expected) && !this.expected.rendered, "stale");
      },
      rendered: block => {
        const issued = this.read();
        const rendered = issued?.rendered;
        const { text } = block;
        bounded(text, this.#bytes);
        check(!block.adds && !this.expected.rendered && rendered && key({ ...issued, rendered: undefined }) === key(this.expected) &&
          block.name === name && text.isWellFormed() && text.trimEnd() === text && text.trim() &&
          rendered.digest === digest(text) && rendered.spans.length === pointers.length, "stale");
        let end = 0;
        for (const [i, pointer] of pointers.entries()) {
          const { from, to } = rendered.spans[i]!;
          check(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= end && to > from && to <= text.length);
          const part = text.slice(from, to);
          check(part.isWellFormed() && digest(part) === pointer.digest, "stale");
          end = to;
        }
        length = text.length;
        this.expected.rendered = { digest: rendered.digest, spans: rendered.spans.map(({ from, to }) => ({ from, to })) };
        check(key(issued) === key(this.expected), "stale");
      },
      placed: (message, from) => {
        check(!this.#frame && message.role === "user" && typeof message.content !== "string" &&
          message.content.length === 1 && message.content[0]?.type === "text", "unknown");
        const text = message.content[0].text;
        bounded(text, this.#bytes);
        check(digest(text.slice(from, from + length)) === this.expected.rendered?.digest, "unknown");
        this.#frame = { digest: digest(text), from, stretch, message: new WeakRef(message) };
      },
    };
  }

  // A new given item supersedes the previous stretch's copy. Permit only
  // the exact existing window line in that one saved range, before call 1.
  async replace({ messages, spans, to }: { messages: readonly Message[]; spans: readonly RequestSpan[]; to: number }) {
    const prior = this.#earlier;
    const current = this.#frame?.message.deref();
    const span = spans[0];
    check(prior && current && !this.#first && spans.length === 1 && span && span.from >= to &&
      span.to === span.from + 1 && span.messages.length === 1 && messages.indexOf(current) >= span.to, "forbidden");
    const before = messages[span.from];
    const after = span.messages[0];
    check(before?.role === "user" && typeof before.content !== "string" && before.content.length === 1 &&
      before.content[0]?.type === "text" && after?.role === "user", "forbidden");
    bounded([before, after], this.#bytes);
    const { start, end, message, hash } = prior.at;
    const text = before.content[0].text;
    check(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start && end <= text.length &&
      digest(text) === message && digest(text.slice(start, end)) === hash && hash !== this.expected.rendered?.digest, "stale");
    const changed = text.slice(0, start) + await prior.line() + text.slice(end);
    check(key(after) === key({ ...before, content: [{ ...before.content[0], text: changed }] }), "forbidden");
    this.#earlier = undefined;
  }

  project(lease: AuthorityLease, request: string, input: Parameters<BeginRequest>[0], work: readonly Message[],
    projection: ReturnType<typeof projectRequest>, materials: readonly SourceMaterial[]) {
    const { agent, scope, run, limits } = lease;
    const { view } = projection;
    const frame = this.#frame;
    const conversation = this.lead.standing?.conversation;
    check(frame && !this.#earlier && conversation && agent && run && scope.turn && !input.fallback &&
      (!this.#latest || this.#latest.assistant && input.call > this.#latest.visible.call), "stale");
    check(work.length <= limits.scan && input.messages.length <= limits.scan && view.entries.length <= limits.scan, "overloaded");
    const block = frame.message.deref();
    const { rendered } = this.expected;
    check(block && rendered && key(agent) === this.#agent && key(scope, run) === this.#grant && work.includes(block) && block.role === "user" &&
      typeof block.content !== "string" && block.content.length === 1 && block.content[0]?.type === "text", "unknown");
    bounded(block.content, limits.bytes);
    const message = input.messages.indexOf(block);
    const src = projection.sources[message];
    check(message >= 0 && message < projection.history && input.messages.lastIndexOf(block) === message &&
      digest(block.content[0].text) === frame.digest && src && "entry" in src && !src.entries &&
      src.message === projection.messages[message] && src.message.role === "user" &&
      key(src.message.content) === key(block.content), "stale");
    const at = view.entries.findIndex(e => e.id === src.entry);
    const held = view.contributions[at];
    const entry = view.entries[at];
    // The standing gate lays its work as a window edit on the owner's
    // wake. The raw inbox entry alone never proves a host contribution.
    check(entry?.conversationId === conversation && held && held.length <= limits.scan, "unknown");
    const wake = saidDataOf(entry);
    check(wake?.wake && "owner" in wake.from && wake.from.owner === true && wake.to === agent.key &&
      wake.session === scope.session && wake.turn === scope.turn && wake.cause?.run === run &&
      wake.cause.turn === scope.turn && !wake.cause.job, "stale");
    const contribution = held.indexOf(src.message);
    check(contribution >= 0 && held.lastIndexOf(src.message) === contribution, "unknown");
    let edit: EntryId | undefined;
    let left = limits.scan;
    for (const row of view.entries) {
      for (const change of row.edits ?? []) {
        check(--left >= 0, "overloaded");
        if (change.target !== src.entry) continue;
        check(!edit && row.conversationId === conversation && row.kind === WINDOW &&
          change.action === "replace" && change.messages[contribution] === src.message, "stale");
        edit = row.id;
      }
    }
    check(edit && (!this.#first || this.#first.edit === edit), "stale");
    const refs = new Set(materials.filter(m => m.mode === "reference").map(m => key(m.source)));
    check(this.expected.pointers.every(p => refs.has(key(p.source))), "unknown");
    this.#materials ??= key(materials);
    const first = this.#first?.visible;
    this.checkSources(materials);
    check(!first || first.entry === src.entry && first.contribution === contribution && first.message === message, "stale");
    const visible: ProducerBriefingReceipt = structuredClone({ ...this.expected, scope, lead: this.lead, recipient: agent,
      rendered, run, role: "stretch", stretch: frame.stretch, conversation, request, call: input.call,
      message, messageRole: "user", block: 0, entry: src.entry, contribution,
      from: frame.from, form: "pointer", status: "request-visible", transport: "unknown", response: "unknown" });
    const attempt = new BriefingAttempt(visible, edit, frame.digest, input.messages);
    this.#latest = attempt;
    this.#first ??= attempt;
    return attempt;
  }

  comparison() {
    const first = this.#first;
    const latest = this.#latest;
    check(first && latest && first.ready() && latest.ready(), "unknown");
    return { first, latest };
  }
}

export class BriefingAttempt {
  stamp?: string;
  assistant?: EntryId;
  #payload = false;
  #transport = false;
  #response = false;

  readonly #prefix: { role: Message["role"]; output?: string[] }[];

  constructor(readonly visible: ProducerBriefingReceipt, readonly edit: EntryId, private readonly frame: string, messages: readonly Message[]) {
    // Only the prefix can move the given slot. Keep structural facts, never
    // the assistant's words, arguments or reasoning signatures.
    this.#prefix = messages.slice(0, visible.message).map(message => {
      if (message.role !== "assistant") return { role: message.role };
      const output = message.content.flatMap(part => part.type === "thinking" ?
        (part.thinkingSignature ? ["reasoning"] : []) : [part.type === "text" ? "message" : "function_call"]);
      return { role: message.role, output };
    });
  }

  claim() {
    return { ...this.visible, edit: this.edit, messageDigest: this.frame };
  }

  // Compare in order. Only Anthropic lifts the initial system row out of
  // messages. Never use a text match to choose or move the given slot.
  payload(api: string | undefined, value: unknown) {
    const responses = api === "openai-responses";
    const anthropic = api === "anthropic-messages";
    const body = value as { messages?: unknown; input?: unknown } | null;
    const rows = responses ? body?.input : body?.messages;
    check(!this.#payload && (responses || anthropic || api === "openai-completions") && Array.isArray(rows), "unknown");
    let slot = 0;
    for (let i = 0; i < this.#prefix.length; i++) {
      const source = this.#prefix[i]!;
      if (anthropic && i === 0 && source.role === "system") continue;
      if (responses && source.output) {
        // Responses emits separate items for signed reasoning, text and calls.
        for (const type of source.output) {
          const item = rows[slot++];
          check(item?.type === type && item.role === (type === "message" ? "assistant" : undefined), "unknown");
        }
        continue;
      }
      const row = rows[slot++];
      if (anthropic && source.role === "toolResult") {
        // A group occupies one user row. No result can stand in for text.
        const start = i;
        while (this.#prefix[i + 1]?.role === "toolResult") i++;
        check(row?.role === "user" && Array.isArray(row.content) && row.content.length === i - start + 1 &&
          row.content.every((part: { type?: string }) => part?.type === "tool_result"), "unknown");
      } else if (source.role === "toolResult") {
        check(responses ? row?.type === "function_call_output" && row.role === undefined : row?.role === "tool", "unknown");
      } else if (source.role === "system") {
        check(!anthropic && (row?.role === "system" || row?.role === "developer"), "unknown");
      } else if (source.role === "user") {
        check(row?.role === "user" && row.type === undefined && (!anthropic || !Array.isArray(row.content) ||
          row.content.every((part: { type?: string }) => part?.type !== "tool_result")), "unknown");
      } else {
        check(row?.role === "assistant", "unknown");
      }
    }
    // Later rows may expand or coalesce. They cannot replace the assigned
    // row, and a second copy of the frame makes its origin ambiguous.
    const matches = (part: { type?: string; text?: unknown }) => part?.type === (responses ? "input_text" : "text") &&
      typeof part.text === "string" && digest(part.text) === this.frame;
    const given = rows[slot];
    check(given?.role === "user" && given.type === undefined && Array.isArray(given.content) &&
      given.content.length === 1 && matches(given.content[0]), "unknown");
    check(!rows.some((row, i) => i !== slot && row?.role === "user" &&
      Array.isArray(row.content) && row.content.some(matches)), "unknown");
    this.#payload = true;
  }

  transport() {
    check(this.#payload && !this.#transport, "uncertain");
    this.#transport = true;
  }

  response(status?: number) {
    check(this.#transport && !this.#response && status !== undefined && status >= 200 && status < 300, "uncertain");
    this.#response = true;
  }

  ready() {
    return this.stamp && (!this.#payload || this.#response);
  }

  receipt(): ProducerBriefingReceipt {
    return structuredClone({ ...this.visible, transport: this.#transport ? "transport" : "unknown",
      response: this.#response ? "response" : "unknown" });
  }
}

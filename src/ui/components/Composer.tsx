// PLAN §§4, 2.1.1.10 (W4). Pi inbox withdrawals address one submission. An answer
// belongs to the exact gate the writer saw. Explicit Connection · Model & Effort pickers,
// and Continue shown strictly when the previous turn ended interrupted/errored.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AgentState, InboxItem, InboxState } from "@earendil-works/pi-durable";
import type { HostModelInfo, PendingApproval, PendingQuestion, RphSessionClient } from "rp-harness/client";
import { useAction, useModal, type ChatProps } from "../hooks/useClient.ts";
import { ContextMeter } from "../mobile/MobileDrawerLayout.tsx";
import { liveState } from "./EntryRow.tsx";
import { capitalizeEffort, formatConnectionLabel, humanizeToolName, shouldShowContinue } from "./entry-helpers.ts";

function Approval({ item, slots, session, client }: ChatProps & { item: PendingApproval }) {
  const { busy, run, error } = useAction();
  const { taskId, key, digest } = item;
  const answer = (approved: boolean) => run(() => client.answerApproval({ taskId, key, digest, approved }));
  const preview = slots?.renderApprovalPreview?.(item, session);
  return <section class="gate">
    <strong>Allow {humanizeToolName(item.tool)}?</strong>
    {preview}
    {preview
      ? <details class="tool-raw"><summary>Arguments</summary><pre>{JSON.stringify(item.args, null, 2)}</pre></details>
      : <pre>{JSON.stringify(item.args, null, 2)}</pre>}
    <div class="actions">
      <button class="primary" disabled={busy} onClick={() => answer(true)}>Approve</button>
      <button disabled={busy} onClick={() => answer(false)}>Deny</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </section>;
}

function Question({ item, client }: ChatProps & { item: PendingQuestion }) {
  const { busy, run, error } = useAction();
  const [text, setText] = useState("");
  const { taskId, key } = item;
  const reply = (answer: string) => run(() => client.answerQuestion({ taskId, key, answer }));
  return <section class="gate">
    <strong>{item.question}</strong>
    <div class="actions">{item.choices?.map(answer =>
      <button type="button" class="choice" disabled={busy} onClick={() => reply(answer)}>{answer}</button>)}</div>
    <form onSubmit={e => { e.preventDefault(); if (text.trim()) void reply(text); }}>
      <input value={text} onInput={e => setText(e.currentTarget.value)} placeholder="Your reply" aria-label="Your reply" />
      <button disabled={busy || !text.trim()}>Reply</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function GateCards(props: ChatProps) {
  const { pendingApprovals, pendingQuestions, status } = props.session;
  const total = pendingApprovals.length + pendingQuestions.length;
  if (!total) return null;
  return <fieldset class="gates" disabled={status !== "live"}>
    {total > 1 && <div class="gates-summary" role="status">
      <span>{total} pending decisions</span>
      <small>Scroll to review all</small>
    </div>}
    {pendingApprovals.map(a => <Approval key={JSON.stringify([a.taskId, a.key, a.digest])} item={a} {...props} />)}
    {pendingQuestions.map(q => <Question key={JSON.stringify([q.taskId, q.key])} item={q} {...props} />)}
  </fieldset>;
}

type Mode = "steer" | "followUp";
const labels = { steer: "Steer", followUp: "Follow-up" };
type Input = Exclude<InboxItem, { mode: "write" }>;

function Queued({ client, session, item, edit }: ChatProps & {
  item: Input; edit?: (text: string, mode: Mode) => void;
}) {
  const { busy, run, error } = useAction();
  const text = typeof item.content === "string" ? item.content :
    item.content.map(p => p.type === "text" ? p.text : "[Image]").join(" ");
  const withdraw = (done?: () => void) => run(() => client.abort({
    conversationId: session.view.conversation.id, submissionId: item.id,
  }), done);
  const disabled = busy || session.status !== "live";
  return <div class="queued">
    <strong>{labels[item.mode]}</strong><span title={text}>{text}</span>
    {edit && typeof item.content === "string" && !item.entry &&
      <button disabled={disabled} onClick={() => withdraw(() => edit(text, item.mode))}>Edit</button>}
    <button disabled={disabled} aria-label="Withdraw queued message" onClick={() => withdraw()}>×</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

function ModelPicker({ client, agent, choices, close }: {
  client: RphSessionClient; agent: AgentState; choices: readonly HostModelInfo[]; close(): void;
}) {
  const { busy, run, error } = useAction();
  const [provider, setProvider] = useState(agent.model?.provider ?? "");
  const [modelId, setModel] = useState(agent.model?.modelId ?? "");
  const keyOf = (p: string, m: string) => JSON.stringify([p, m]);
  const currentKey = keyOf(provider, modelId);
  const selected = choices.some(c => keyOf(c.provider, c.modelId) === currentKey) ? currentKey : "";
  return <dialog ref={useModal()} onCancel={close} class="model-sheet" aria-label="Model">
    <h2>Choose a model</h2>
    {choices.length > 0 && <label>Configured connection &amp; model
      <select aria-label="Configured model" value={selected} onChange={e => {
        const picked = choices.find(c => keyOf(c.provider, c.modelId) === e.currentTarget.value);
        if (!picked) return;
        setProvider(picked.provider);
        setModel(picked.modelId);
      }}>
        {!selected && <option value="">Custom…</option>}
        {choices.map(c => <option key={keyOf(c.provider, c.modelId)} value={keyOf(c.provider, c.modelId)}>
          {(c.connectionName || c.name || c.provider) + " · " + c.modelId}
        </option>)}
      </select>
    </label>}
    <label>Provider<input value={provider} onInput={e => setProvider(e.currentTarget.value)} /></label>
    <label>Model ID<input value={modelId} onInput={e => setModel(e.currentTarget.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <div class="actions"><button onClick={close}>Cancel</button>
      <button class="primary" disabled={busy || !provider.trim() || !modelId.trim()}
        onClick={() => run(() => client.configure({ model: { provider, modelId } }), close)}>Apply</button>
    </div>
  </dialog>;
}

type Draft = {
  text: string; change(text: string): void; send(): void; close(): void;
  busy: boolean; disabled: boolean; error: string;
};

function Box({ draft, sheet = false }: { draft: Draft; sheet?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (!sheet) {
      el.style.height = "auto";
      el.style.height = el.scrollHeight + "px";
    }
  }, [draft.text, sheet]);
  return <textarea ref={ref} rows={1} value={draft.text} readOnly={draft.busy}
    placeholder="Write a message…" aria-label={sheet ? "Expanded draft" : "Message"}
    autoFocus={sheet} onInput={e => draft.change(e.currentTarget.value)}
    onKeyDown={e => {
      if (e.key !== "Enter" || e.isComposing || (e.shiftKey && !e.metaKey && !e.ctrlKey)) return;
      e.preventDefault();
      if (!e.repeat && !draft.disabled) draft.send();
    }} />;
}

function DraftSheet({ draft }: { draft: Draft }) {
  const words = draft.text.match(/\S+/gu)?.length ?? 0;
  return <dialog ref={useModal()} class="draft" data-rph="draft-sheet" onCancel={draft.close} aria-label="Expanded draft">
    <header><h2>Draft</h2><button onClick={draft.close}>Close</button></header>
    <Box draft={draft} sheet />
    {draft.error && <p role="alert">{draft.error}</p>}
    <footer><span>{words} {words === 1 ? "word" : "words"} · {Array.from(draft.text).length} characters</span>
      <button class="primary" disabled={draft.disabled} onClick={draft.send}>Send ↑</button></footer>
  </dialog>;
}

export function Composer({ openContext, drafts, showContextMeter = true, ...props }: ChatProps & {
  openContext(): void; drafts: Map<string, string>; showContextMeter?: boolean;
}) {
  const { client, session, models } = props;
  const key = JSON.stringify([session.id, session.view.conversation.id]);
  const [text, setText] = useState(() => drafts.get(key) ?? "");
  const [sheet, expand] = useState(false);
  const [modelOpen, choose] = useState(false);
  const [mode, setMode] = useState<Mode>("steer");
  const [loadedModels, setLoadedModels] = useState<readonly HostModelInfo[]>(models ?? []);
  const sending = useAction();
  const action = useAction();

  useEffect(() => {
    if (models && models.length > 0) {
      setLoadedModels(models);
      return;
    }
    let active = true;
    void client.listModels?.().then(list => {
      if (active && Array.isArray(list)) setLoadedModels(list);
    }).catch(() => {});
    return () => { active = false; };
  }, [client, models]);

  const live = liveState(session);
  const running = !!live.run;
  const offline = session.status !== "live";
  const agent = (session.view.docs["pi.agent"] ?? {}) as AgentState;
  const queue = (session.view.docs["pi.inbox"] as InboxState)?.items ?? [];
  const canContinue = shouldShowContinue(live, session.view.entries);

  const change = (value: string) => {
    if (value) drafts.set(key, value);
    else drafts.delete(key);
    setText(value);
  };
  const draft: Draft = {
    text, change, busy: sending.busy, disabled: sending.busy || offline || !text.trim(),
    close: () => expand(false), error: sending.error,
    send: () => sending.run(() => client.submit({ text, whenBusy: mode }), () => {
      if (drafts.get(key) === text) change("");
      expand(false);
    }),
  };
  const effort = agent.thinkingLevel ?? "off";
  const levels = ["off", "low", "medium", "high", "xhigh"];
  if (!levels.includes(effort)) levels.push(effort);

  const modelChoices = models?.length ? models : loadedModels;
  const modelLabel = formatConnectionLabel(modelChoices, agent.model?.provider, agent.model?.modelId);

  return <div class="compose-wrap">
    <div class="queue">{queue.map(item => item.mode !== "write" &&
      <Queued key={item.id} {...props} item={item} edit={text ? undefined : (content, when) => {
        const written = drafts.get(key);
        change(written ? written + "\n" + content : content);
        setMode(when);
      }} />)}</div>
    {(sending.error || action.error) && <p role="alert">{sending.error || action.error}</p>}
    <div class="composer" data-rph="composer">
      {running && <div class="modes">{(["steer", "followUp"] as const).map(value =>
        <button aria-pressed={mode === value} onClick={() => setMode(value)}>{labels[value]}</button>)}</div>}
      <div class="writing">
        <Box draft={draft} />
        <button class="icon" aria-label="Expand draft" title="Expand draft" onClick={() => expand(true)}>
          <svg width="17" height="17" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.6" fill="none">
            <path d="M12 3h5v5m0-5-6 6M8 17H3v-5m0 5 6-6" />
          </svg>
        </button>
      </div>
      <div class="toolbar">
        <button aria-label="Choose model" class="model" data-rph="model-picker" disabled={offline}
          title={modelLabel} onClick={() => choose(true)}>
          <span class="model-label">{modelLabel}</span><span aria-hidden="true">▾</span>
        </button>
        <select aria-label="Thinking effort" class="effort-select" data-rph="effort-picker" value={effort}
          disabled={offline || action.busy}
          onChange={e => {
            const thinkingLevel = e.currentTarget.value as AgentState["thinkingLevel"];
            void action.run(() => client.configure({ thinkingLevel }));
          }}>
          {levels.map(level => <option value={level}>Effort: {capitalizeEffort(level)}</option>)}
        </select>
        {showContextMeter && <ContextMeter inventory={session.contextInventory} open={openContext} compact />}
        <div class="send-controls">
          {running
            ? <button class="stop" disabled={offline || action.busy}
                onClick={() => action.run(() => client.abort({}))}>■ Stop</button>
            : canContinue
              ? <button disabled={offline || action.busy}
                  onClick={() => action.run(() => client.continueRun({}))}>Continue</button>
              : null}
          <button class="primary" data-rph="send" disabled={draft.disabled} onClick={draft.send}>Send ↑</button>
        </div>
      </div>
    </div>
    {sheet && <DraftSheet draft={draft} />}
    {modelOpen && <ModelPicker client={client} agent={agent} choices={modelChoices} close={() => choose(false)} />}
  </div>;
}

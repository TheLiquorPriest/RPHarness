// PLAN §§4, 2.1.1.10 (W4). Pi inbox withdrawals address one submission. An answer
// belongs to the exact gate the writer saw. Explicit Connection · Model & Effort pickers,
// and Continue shown strictly when the previous turn ended interrupted/errored.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AgentState, InboxItem, InboxState } from "@earendil-works/pi-durable";
import type { HostModelInfo, HumanGateResolveOutcome, PendingApproval, PendingQuestion, RphSessionClient } from "rp-harness/client";
import { useAction, useModal, type ChatProps } from "../hooks/useClient.ts";
import { ContextMeter } from "../mobile/MobileDrawerLayout.tsx";
import { liveState } from "./EntryRow.tsx";
import { canonicalProvider } from "../../models/provider.ts";
import { capitalizeEffort, effortOptions, findModelInfo, formatConnectionLabel, humanConnection, humanizeToolName, shouldShowContinue } from "./entry-helpers.ts";

const gateMessages = {
  already_answered: "Already answered — refreshing.",
  target_changed: "This request changed — review the updated details.",
  expired: "This request expired before it could be answered.",
};
type GateStatus = Exclude<HumanGateResolveOutcome["status"], "resolved">;
type GateProps<T> = ChatProps & { item: T; notice?: GateStatus; report(status: GateStatus): void };

function Approval({ item, slots, session, client, notice, report }: GateProps<PendingApproval>) {
  const { busy: sending, run, error } = useAction();
  const busy = sending || !!notice;
  const { taskId, key, callId, revision, digest } = item;
  const answer = (decision: "approve" | "deny" | "approve_spend_limit" | "end_job") =>
    run(async () => {
      const outcome = await client.answerApproval({ taskId, key, callId, expectedRevision: revision, digest, decision });
      if (outcome.status !== "resolved") report(outcome.status);
    });
  const preview = slots?.renderApprovalPreview?.(item, session);
  const isSpend = item.kind === "spend_limit";
  return <section class="gate">
    <strong>{isSpend ? "Spend limit reached" : `Allow ${humanizeToolName(item.tool ?? "action")}?`}</strong>
    {preview}
    {isSpend && item.spendSnapshot && <p class="subtle">
      Spent ${item.spendSnapshot.currentUsd.toFixed(4)} / ${item.spendSnapshot.limitUsd.toFixed(4)} ({item.spendSnapshot.tokensUsed.toLocaleString()} tokens)
    </p>}
    {item.args !== undefined && (preview
      ? <details class="tool-raw"><summary>Arguments</summary><pre>{JSON.stringify(item.args, null, 2)}</pre></details>
      : <pre>{JSON.stringify(item.args, null, 2)}</pre>)}
    <div class="actions">
      {isSpend ? <>
        <button class="primary" disabled={busy} onClick={() => answer("approve_spend_limit")}>Approve Spend Limit</button>
        <button disabled={busy} onClick={() => answer("end_job")}>End Job</button>
      </> : <>
        <button class="primary" disabled={busy} onClick={() => answer("approve")}>Approve</button>
        <button disabled={busy} onClick={() => answer("deny")}>Deny</button>
      </>}
    </div>
    {notice && <p role="status">{gateMessages[notice]}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function Question({ item, client, notice, report }: GateProps<PendingQuestion>) {
  const { busy: sending, run, error } = useAction();
  const busy = sending || !!notice;
  const [text, setText] = useState("");
  const { taskId, key, callId, revision } = item;
  const reply = (action: "answer" | "pass_empty", answer?: string) =>
    run(async () => {
      const outcome = await client.answerQuestion({
        taskId, key, callId, expectedRevision: revision, action, ...(answer !== undefined ? { answer } : {}),
      });
      if (outcome.status !== "resolved") report(outcome.status);
    });
  return <section class="gate">
    <strong>{item.question}</strong>
    <div class="actions">
      {item.choices?.map(answer =>
        <button type="button" class="choice" disabled={busy} onClick={() => reply("answer", answer)}>{answer}</button>)}
      <button type="button" disabled={busy} onClick={() => reply("pass_empty")}>Go on (no note)</button>
    </div>
    <form onSubmit={e => { e.preventDefault(); if (!busy && text.trim()) void reply("answer", text); }}>
      <input value={text} onInput={e => setText(e.currentTarget.value)} placeholder="Your reply" aria-label="Your reply" />
      <button disabled={busy || !text.trim()}>Reply</button>
    </form>
    {notice && <p role="status">{gateMessages[notice]}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function GateCards(props: ChatProps) {
  return <Decisions key={JSON.stringify([props.session.id, props.session.view.conversation.id])} {...props} />;
}

// The live watch can replace or retire a gate before its CAS reply arrives.
// Keep that reply visible without attaching it to the next revision.
function Decisions(props: ChatProps) {
  const { pendingApprovals, pendingQuestions, status } = props.session;
  const [notices, setNotices] = useState(() => new Map<string, GateStatus>());
  function update(key: string, notice?: GateStatus) {
    setNotices(previous => {
      const next = new Map(previous);
      if (notice) next.set(key, notice);
      else next.delete(key);
      return next;
    });
  }
  const total = pendingApprovals.length + pendingQuestions.length;
  if (!total && !notices.size) return null;
  const gates = [...pendingApprovals, ...pendingQuestions].map(item => ({
    item, key: JSON.stringify([item.kind, item.taskId, item.key, item.callId, item.revision, "digest" in item ? item.digest : undefined]),
  }));
  const current = new Set(gates.map(gate => gate.key));
  return <fieldset class="gates" disabled={status !== "live"}>
    {total > 1 && <div class="gates-summary" role="status">
      <span>{total} pending decisions</span>
      <small>Scroll to review all</small>
    </div>}
    {Array.from(notices, ([key, notice]) => !current.has(key) && <div class="gate" key={key}>
      <p role="status">{notice === "already_answered" ? "Already answered." : gateMessages[notice]}</p>
      <button type="button" onClick={() => update(key)}>Dismiss</button>
    </div>)}
    {gates.map(({ item, key }) => {
      const report = (notice: GateStatus) => update(key, notice);
      return "digest" in item
        ? <Approval key={key} item={item} notice={notices.get(key)} report={report} {...props} />
        : <Question key={key} item={item} notice={notices.get(key)} report={report} {...props} />;
    })}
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
  const [provider, setProvider] = useState(canonicalProvider(agent.model?.provider ?? ""));
  const [modelId, setModel] = useState(agent.model?.modelId ?? "");
  const info = findModelInfo(choices, provider, modelId.trim());
  const connection = info ?? choices.find(c => canonicalProvider(c.provider) === provider);
  const selected = info ? String(choices.indexOf(info)) : "";
  const target = choices.length ? connection?.provider : humanConnection(provider);
  const apply = () => {
    if (!target) return;
    const model = { provider: canonicalProvider(target), modelId: modelId.trim() };
    const thinkingLevel = effortOptions(info, agent.thinkingLevel).next;
    return run(() => client.configure({ model, ...(thinkingLevel && { thinkingLevel }) }), close);
  };
  return <dialog ref={useModal()} onCancel={close} class="model-sheet" aria-label="Model">
    <h2>Choose a model</h2>
    {choices.length > 0 && <label>Configured connection &amp; model
      <select aria-label="Configured model" value={selected} onChange={e => {
        const picked = choices[Number(e.currentTarget.value)];
        if (!picked || !e.currentTarget.value) return;
        setProvider(canonicalProvider(picked.provider));
        setModel(picked.modelId);
      }}>
        {!selected && <option value="" disabled>{connection
          ? formatConnectionLabel([connection], connection.provider, "Custom model") : "Choose a connection"}</option>}
        {choices.map((c, index) => <option key={index} value={String(index)}>
          {formatConnectionLabel([c], c.provider, c.modelId)}
        </option>)}
      </select>
    </label>}
    {!choices.length && <label>Provider<input value={humanConnection(provider) ?? ""} onInput={e => setProvider(e.currentTarget.value)} /></label>}
    <label>Model ID<input value={modelId} onInput={e => setModel(e.currentTarget.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <div class="actions"><button onClick={close}>Cancel</button>
      <button class="primary" disabled={busy || !target || !modelId.trim()} onClick={apply}>Apply</button>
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
      if (e.key !== "Enter" || e.isComposing) return;
      const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
      if (!e.metaKey && !e.ctrlKey && (e.shiftKey || coarse)) return;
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
  const suppliedModels = models;
  const [loadedModels, setLoadedModels] = useState<readonly HostModelInfo[] | "loading" | "error">("loading");
  const [modelAttempt, retryModels] = useState(0);
  const sending = useAction();
  const action = useAction();

  useEffect(() => {
    if (suppliedModels) return;
    setLoadedModels("loading");
    let active = true;
    async function loadModels() {
      try {
        const list = await client.listModels?.() ?? [];
        if (active) setLoadedModels(Array.isArray(list) ? list : "error");
      } catch {
        if (active) setLoadedModels("error");
      }
    }
    void loadModels();
    return () => { active = false; };
  }, [client, suppliedModels, modelAttempt]);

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
  const modelChoices = suppliedModels ?? (typeof loadedModels === "string" ? undefined : loadedModels);
  const selectedModel = findModelInfo(modelChoices, agent.model?.provider, agent.model?.modelId);
  const { levels, active: effort } = effortOptions(selectedModel, agent.thinkingLevel);
  const modelLabel = formatConnectionLabel(modelChoices, agent.model?.provider, agent.model?.modelId);

  return <div class="compose-wrap">
    <div class="queue">{queue.map(item => item.mode !== "write" &&
      <Queued key={item.id} {...props} item={item} edit={text ? undefined : (content, when) => {
        const written = drafts.get(key);
        change(written ? written + "\n" + content : content);
        setMode(when);
      }} />)}</div>
    {!suppliedModels && loadedModels === "error" && <p role="alert">Couldn’t load configured models.{" "}
      <button type="button" disabled={offline} onClick={() => retryModels(n => n + 1)}>Retry</button>
    </p>}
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
        <button aria-label="Choose model" class="model" data-rph="model-picker" disabled={offline || !modelChoices}
          title={modelLabel} onClick={() => choose(true)}>
          <span class="model-label">{modelLabel}</span><span aria-hidden="true">▾</span>
        </button>
        {levels.length > 0 && <select aria-label="Thinking effort" class="effort-select" data-rph="effort-picker" value={effort}
          disabled={offline || action.busy}
          onChange={e => {
            const thinkingLevel = e.currentTarget.value as AgentState["thinkingLevel"];
            void action.run(() => client.configure({ thinkingLevel }));
          }}>
          {levels.map(level => <option key={level} value={level}>Effort: {capitalizeEffort(level)}</option>)}
        </select>}
        {props.slots?.renderComposerAccessory?.(session)}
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
    {modelOpen && modelChoices && <ModelPicker client={client} agent={agent} choices={modelChoices} close={() => choose(false)} />}
  </div>;
}

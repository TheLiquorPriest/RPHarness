import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "preact/jsx-runtime";
// PLAN §§4, 2.1.1.10 (W4). Pi inbox withdrawals address one submission. An answer
// belongs to the exact gate the writer saw. Explicit Connection · Model & Effort pickers,
// and Continue shown strictly when the previous turn ended interrupted/errored.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useAction, useModal } from "../hooks/useClient.js";
import { ContextMeter } from "../mobile/MobileDrawerLayout.js";
import { liveState } from "./EntryRow.js";
import { canonicalProvider } from "../../models/provider.js";
import { capitalizeEffort, effortOptions, findModelInfo, formatConnectionLabel, humanConnection, humanizeToolName, shouldShowContinue } from "./entry-helpers.js";
const gateMessages = {
    already_answered: "Already answered — refreshing.",
    target_changed: "This request changed — review the updated details.",
    expired: "This request expired before it could be answered.",
};
function Approval({ item, slots, session, client, notice, report }) {
    const { busy: sending, run, error } = useAction();
    const busy = sending || !!notice;
    const { taskId, key, callId, revision, digest } = item;
    const answer = (decision) => run(async () => {
        const outcome = await client.answerApproval({ taskId, key, callId, expectedRevision: revision, digest, decision });
        if (outcome.status !== "resolved")
            report(outcome.status);
    });
    const preview = slots?.renderApprovalPreview?.(item, session);
    const isSpend = item.kind === "spend_limit";
    return _jsxs("section", { class: "gate", children: [_jsx("strong", { children: isSpend ? "Spend limit reached" : `Allow ${humanizeToolName(item.tool ?? "action")}?` }), preview, isSpend && item.spendSnapshot && _jsxs("p", { class: "subtle", children: ["Spent $", item.spendSnapshot.currentUsd.toFixed(4), " / $", item.spendSnapshot.limitUsd.toFixed(4), " (", item.spendSnapshot.tokensUsed.toLocaleString(), " tokens)"] }), item.args !== undefined && (preview
                ? _jsxs("details", { class: "tool-raw", children: [_jsx("summary", { children: "Arguments" }), _jsx("pre", { children: JSON.stringify(item.args, null, 2) })] })
                : _jsx("pre", { children: JSON.stringify(item.args, null, 2) })), _jsx("div", { class: "actions", children: isSpend ? _jsxs(_Fragment, { children: [_jsx("button", { class: "primary", disabled: busy, onClick: () => answer("approve_spend_limit"), children: "Approve Spend Limit" }), _jsx("button", { disabled: busy, onClick: () => answer("end_job"), children: "End Job" })] }) : _jsxs(_Fragment, { children: [_jsx("button", { class: "primary", disabled: busy, onClick: () => answer("approve"), children: "Approve" }), _jsx("button", { disabled: busy, onClick: () => answer("deny"), children: "Deny" })] }) }), notice && _jsx("p", { role: "status", children: gateMessages[notice] }), error && _jsx("p", { role: "alert", children: error })] });
}
function Question({ item, client, notice, report }) {
    const { busy: sending, run, error } = useAction();
    const busy = sending || !!notice;
    const [text, setText] = useState("");
    const { taskId, key, callId, revision } = item;
    const reply = (action, answer) => run(async () => {
        const outcome = await client.answerQuestion({
            taskId, key, callId, expectedRevision: revision, action, ...(answer !== undefined ? { answer } : {}),
        });
        if (outcome.status !== "resolved")
            report(outcome.status);
    });
    return _jsxs("section", { class: "gate", children: [_jsx("strong", { children: item.question }), _jsxs("div", { class: "actions", children: [item.choices?.map(answer => _jsx("button", { type: "button", class: "choice", disabled: busy, onClick: () => reply("answer", answer), children: answer })), _jsx("button", { type: "button", disabled: busy, onClick: () => reply("pass_empty"), children: "Go on (no note)" })] }), _jsxs("form", { onSubmit: e => { e.preventDefault(); if (!busy && text.trim())
                    void reply("answer", text); }, children: [_jsx("input", { value: text, onInput: e => setText(e.currentTarget.value), placeholder: "Your reply", "aria-label": "Your reply" }), _jsx("button", { disabled: busy || !text.trim(), children: "Reply" })] }), notice && _jsx("p", { role: "status", children: gateMessages[notice] }), error && _jsx("p", { role: "alert", children: error })] });
}
export function GateCards(props) {
    return _jsx(Decisions, { ...props }, JSON.stringify([props.session.id, props.session.view.conversation.id]));
}
// The live watch can replace or retire a gate before its CAS reply arrives.
// Keep that reply visible without attaching it to the next revision.
function Decisions(props) {
    const { pendingApprovals, pendingQuestions, status } = props.session;
    const [notices, setNotices] = useState(() => new Map());
    function update(key, notice) {
        setNotices(previous => {
            const next = new Map(previous);
            if (notice)
                next.set(key, notice);
            else
                next.delete(key);
            return next;
        });
    }
    const total = pendingApprovals.length + pendingQuestions.length;
    if (!total && !notices.size)
        return null;
    const gates = [...pendingApprovals, ...pendingQuestions].map(item => ({
        item, key: JSON.stringify([item.kind, item.taskId, item.key, item.callId, item.revision, "digest" in item ? item.digest : undefined]),
    }));
    const current = new Set(gates.map(gate => gate.key));
    return _jsxs("fieldset", { class: "gates", disabled: status !== "live", children: [total > 1 && _jsxs("div", { class: "gates-summary", role: "status", children: [_jsxs("span", { children: [total, " pending decisions"] }), _jsx("small", { children: "Scroll to review all" })] }), Array.from(notices, ([key, notice]) => !current.has(key) && _jsxs("div", { class: "gate", children: [_jsx("p", { role: "status", children: notice === "already_answered" ? "Already answered." : gateMessages[notice] }), _jsx("button", { type: "button", onClick: () => update(key), children: "Dismiss" })] }, key)), gates.map(({ item, key }) => {
                const report = (notice) => update(key, notice);
                return "digest" in item
                    ? _jsx(Approval, { item: item, notice: notices.get(key), report: report, ...props }, key)
                    : _jsx(Question, { item: item, notice: notices.get(key), report: report, ...props }, key);
            })] });
}
const labels = { steer: "Steer", followUp: "Follow-up" };
function Queued({ client, session, item, edit }) {
    const { busy, run, error } = useAction();
    const text = typeof item.content === "string" ? item.content :
        item.content.map(p => p.type === "text" ? p.text : "[Image]").join(" ");
    const withdraw = (done) => run(() => client.abort({
        conversationId: session.view.conversation.id, submissionId: item.id,
    }), done);
    const disabled = busy || session.status !== "live";
    return _jsxs("div", { class: "queued", children: [_jsx("strong", { children: labels[item.mode] }), _jsx("span", { title: text, children: text }), edit && typeof item.content === "string" && !item.entry &&
                _jsx("button", { disabled: disabled, onClick: () => withdraw(() => edit(text, item.mode)), children: "Edit" }), _jsx("button", { disabled: disabled, "aria-label": "Withdraw queued message", onClick: () => withdraw(), children: "\u00D7" }), error && _jsx("p", { role: "alert", children: error })] });
}
function ModelPicker({ client, agent, choices, close }) {
    const { busy, run, error } = useAction();
    const [provider, setProvider] = useState(canonicalProvider(agent.model?.provider ?? ""));
    const [modelId, setModel] = useState(agent.model?.modelId ?? "");
    const info = findModelInfo(choices, provider, modelId.trim());
    const connection = info ?? choices.find(c => canonicalProvider(c.provider) === provider);
    const selected = info ? String(choices.indexOf(info)) : "";
    const target = choices.length ? connection?.provider : humanConnection(provider);
    const apply = () => {
        if (!target)
            return;
        const model = { provider: canonicalProvider(target), modelId: modelId.trim() };
        const thinkingLevel = effortOptions(info, agent.thinkingLevel).next;
        return run(() => client.configure({ model, ...(thinkingLevel && { thinkingLevel }) }), close);
    };
    return _jsxs("dialog", { ref: useModal(), onCancel: close, class: "model-sheet", "aria-label": "Model", children: [_jsx("h2", { children: "Choose a model" }), choices.length > 0 && _jsxs("label", { children: ["Configured connection & model", _jsxs("select", { "aria-label": "Configured model", value: selected, onChange: e => {
                            const picked = choices[Number(e.currentTarget.value)];
                            if (!picked || !e.currentTarget.value)
                                return;
                            setProvider(canonicalProvider(picked.provider));
                            setModel(picked.modelId);
                        }, children: [!selected && _jsx("option", { value: "", disabled: true, children: connection
                                    ? formatConnectionLabel([connection], connection.provider, "Custom model") : "Choose a connection" }), choices.map((c, index) => _jsx("option", { value: String(index), children: formatConnectionLabel([c], c.provider, c.modelId) }, index))] })] }), !choices.length && _jsxs("label", { children: ["Provider", _jsx("input", { value: humanConnection(provider) ?? "", onInput: e => setProvider(e.currentTarget.value) })] }), _jsxs("label", { children: ["Model ID", _jsx("input", { value: modelId, onInput: e => setModel(e.currentTarget.value) })] }), error && _jsx("p", { role: "alert", children: error }), _jsxs("div", { class: "actions", children: [_jsx("button", { onClick: close, children: "Cancel" }), _jsx("button", { class: "primary", disabled: busy || !target || !modelId.trim(), onClick: apply, children: "Apply" })] })] });
}
function Box({ draft, sheet = false }) {
    const ref = useRef(null);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!sheet) {
            el.style.height = "auto";
            el.style.height = el.scrollHeight + "px";
        }
    }, [draft.text, sheet]);
    return _jsx("textarea", { ref: ref, rows: 1, value: draft.text, readOnly: draft.busy, placeholder: "Write a message\u2026", "aria-label": sheet ? "Expanded draft" : "Message", autoFocus: sheet, onInput: e => draft.change(e.currentTarget.value), onKeyDown: e => {
            if (e.key !== "Enter" || e.isComposing)
                return;
            const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
            if (!e.metaKey && !e.ctrlKey && (e.shiftKey || coarse))
                return;
            e.preventDefault();
            if (!e.repeat && !draft.disabled)
                draft.send();
        } });
}
function DraftSheet({ draft }) {
    const words = draft.text.match(/\S+/gu)?.length ?? 0;
    return _jsxs("dialog", { ref: useModal(), class: "draft", "data-rph": "draft-sheet", onCancel: draft.close, "aria-label": "Expanded draft", children: [_jsxs("header", { children: [_jsx("h2", { children: "Draft" }), _jsx("button", { onClick: draft.close, children: "Close" })] }), _jsx(Box, { draft: draft, sheet: true }), draft.error && _jsx("p", { role: "alert", children: draft.error }), _jsxs("footer", { children: [_jsxs("span", { children: [words, " ", words === 1 ? "word" : "words", " \u00B7 ", Array.from(draft.text).length, " characters"] }), _jsx("button", { class: "primary", disabled: draft.disabled, onClick: draft.send, children: "Send \u2191" })] })] });
}
export function Composer({ openContext, drafts, showContextMeter = true, ...props }) {
    const { client, session, models } = props;
    const key = JSON.stringify([session.id, session.view.conversation.id]);
    const [text, setText] = useState(() => drafts.get(key) ?? "");
    const [sheet, expand] = useState(false);
    const [modelOpen, choose] = useState(false);
    const [mode, setMode] = useState("steer");
    const suppliedModels = models;
    const [loadedModels, setLoadedModels] = useState("loading");
    const [modelAttempt, retryModels] = useState(0);
    const sending = useAction();
    const action = useAction();
    useEffect(() => {
        if (suppliedModels)
            return;
        setLoadedModels("loading");
        let active = true;
        async function loadModels() {
            try {
                const list = await client.listModels?.() ?? [];
                if (active)
                    setLoadedModels(Array.isArray(list) ? list : "error");
            }
            catch {
                if (active)
                    setLoadedModels("error");
            }
        }
        void loadModels();
        return () => { active = false; };
    }, [client, suppliedModels, modelAttempt]);
    const live = liveState(session);
    const running = !!live.run;
    const offline = session.status !== "live";
    const agent = (session.view.docs["pi.agent"] ?? {});
    const queue = session.view.docs["pi.inbox"]?.items ?? [];
    const canContinue = shouldShowContinue(live, session.view.entries);
    const change = (value) => {
        if (value)
            drafts.set(key, value);
        else
            drafts.delete(key);
        setText(value);
    };
    const draft = {
        text, change, busy: sending.busy, disabled: sending.busy || offline || !text.trim(),
        close: () => expand(false), error: sending.error,
        send: () => sending.run(() => client.submit({ text, whenBusy: mode }), () => {
            if (drafts.get(key) === text)
                change("");
            expand(false);
        }),
    };
    const modelChoices = suppliedModels ?? (typeof loadedModels === "string" ? undefined : loadedModels);
    const selectedModel = findModelInfo(modelChoices, agent.model?.provider, agent.model?.modelId);
    const { levels, active: effort } = effortOptions(selectedModel, agent.thinkingLevel);
    const modelLabel = formatConnectionLabel(modelChoices, agent.model?.provider, agent.model?.modelId);
    return _jsxs("div", { class: "compose-wrap", children: [_jsx("div", { class: "queue", children: queue.map(item => item.mode !== "write" &&
                    _jsx(Queued, { ...props, item: item, edit: text ? undefined : (content, when) => {
                            const written = drafts.get(key);
                            change(written ? written + "\n" + content : content);
                            setMode(when);
                        } }, item.id)) }), !suppliedModels && loadedModels === "error" && _jsxs("p", { role: "alert", children: ["Couldn\u2019t load configured models.", " ", _jsx("button", { type: "button", disabled: offline, onClick: () => retryModels(n => n + 1), children: "Retry" })] }), (sending.error || action.error) && _jsx("p", { role: "alert", children: sending.error || action.error }), _jsxs("div", { class: "composer", "data-rph": "composer", children: [running && _jsx("div", { class: "modes", children: ["steer", "followUp"].map(value => _jsx("button", { "aria-pressed": mode === value, onClick: () => setMode(value), children: labels[value] })) }), _jsxs("div", { class: "writing", children: [_jsx(Box, { draft: draft }), _jsx("button", { class: "icon", "aria-label": "Expand draft", title: "Expand draft", onClick: () => expand(true), children: _jsx("svg", { width: "17", height: "17", viewBox: "0 0 20 20", stroke: "currentColor", "stroke-width": "1.6", fill: "none", children: _jsx("path", { d: "M12 3h5v5m0-5-6 6M8 17H3v-5m0 5 6-6" }) }) })] }), _jsxs("div", { class: "toolbar", children: [_jsxs("button", { "aria-label": "Choose model", class: "model", "data-rph": "model-picker", disabled: offline || !modelChoices, title: modelLabel, onClick: () => choose(true), children: [_jsx("span", { class: "model-label", children: modelLabel }), _jsx("span", { "aria-hidden": "true", children: "\u25BE" })] }), levels.length > 0 && _jsx("select", { "aria-label": "Thinking effort", class: "effort-select", "data-rph": "effort-picker", value: effort, disabled: offline || action.busy, onChange: e => {
                                    const thinkingLevel = e.currentTarget.value;
                                    void action.run(() => client.configure({ thinkingLevel }));
                                }, children: levels.map(level => _jsxs("option", { value: level, children: ["Effort: ", capitalizeEffort(level)] }, level)) }), props.slots?.renderComposerAccessory?.(session), showContextMeter && _jsx(ContextMeter, { inventory: session.contextInventory, open: openContext, compact: true }), _jsxs("div", { class: "send-controls", children: [running
                                        ? _jsx("button", { class: "stop", disabled: offline || action.busy, onClick: () => action.run(() => client.abort({})), children: "\u25A0 Stop" })
                                        : canContinue
                                            ? _jsx("button", { disabled: offline || action.busy, onClick: () => action.run(() => client.continueRun({})), children: "Continue" })
                                            : null, _jsx("button", { class: "primary", "data-rph": "send", disabled: draft.disabled, onClick: draft.send, children: "Send \u2191" })] })] })] }), sheet && _jsx(DraftSheet, { draft: draft }), modelOpen && modelChoices && _jsx(ModelPicker, { client: client, agent: agent, choices: modelChoices, close: () => choose(false) })] });
}
//# sourceMappingURL=Composer.js.map
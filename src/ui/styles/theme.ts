// PLAN §4. Scoped styles and reversible host variables keep the kit independent
// of the embedding page. Mobile and desktop use the same ink and paper palette.
const dark: Record<string, string> = {
  bg: "#111318", panel: "#171a21", surface: "#1f242e", text: "#eceef2", muted: "#9aa3b2",
  line: "#2c323e", gold: "#d9a441", accent: "#e6b863", live: "#3fb998", error: "#e06c75",
  tint: "#302a21", bubble: "#242b36", shadow: "#0005",
};
const light = {
  bg: "#faf9f6", panel: "#ffffff", surface: "#f2f1ed", text: "#1c1e24", muted: "#59616e",
  line: "#dfdfdb", gold: "#d9a441", accent: "#865608", live: "#137962", error: "#ad3943",
  tint: "#fbefd4", bubble: "#ebeef3", shadow: "#32200014",
};
function vars(palette: Record<string, string>) {
  return Object.entries(palette).map(([key, value]) => "--rph-" + key + ":" + value).join(";");
}

export function applyThemeVars(el: HTMLElement, theme: string | Record<string, string> = "dark") {
  const previous = el.getAttribute("data-rph-theme");
  const custom = new Map<string, [string, string]>();
  el.setAttribute("data-rph-theme", theme === "light" ? "light" : "dark");
  if (typeof theme === "object") {
    for (const [name, value] of Object.entries(theme)) {
      const key = name.startsWith("--") ? name : "--rph-" + name;
      custom.set(key, [el.style.getPropertyValue(key), el.style.getPropertyPriority(key)]);
      el.style.setProperty(key, value);
    }
  }
  return () => {
    if (previous === null) el.removeAttribute("data-rph-theme");
    else el.setAttribute("data-rph-theme", previous);
    for (const [key, [value, priority]] of custom) el.style.setProperty(key, value, priority);
  };
}

export const RPH_UI_CSS = `
[data-rph-theme=dark],.rph:where(:not([data-rph-theme] > *)) { ${vars(dark)}; color-scheme:dark }
[data-rph-theme=light] { ${vars(light)}; color-scheme:light }
.rph {
  position:relative; height:100%; width:100%; min-width:0; overflow:hidden; isolation:isolate;
  background:var(--rph-bg); color:var(--rph-text); text-align:left;
  font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
  -webkit-font-smoothing:antialiased; overflow-wrap:anywhere;
  --serif: Georgia,"Iowan Old Style","Times New Roman",serif;
  --border:1px solid var(--rph-line);
  &, & *, & *::before, & *::after { box-sizing:border-box; scrollbar-color:var(--rph-line) transparent; scrollbar-width:thin }
  & h1,& h2,& h3,& h4,& p,& ul,& ol,& pre { margin:0 }
  & button,& textarea,& input,& select {
    font:inherit; color:inherit; background:transparent; border:none; margin:0; min-width:0;
    letter-spacing:normal; max-width:100%; text-transform:none;
  }
  & button,& select {
    display:inline-flex; align-items:center; justify-content:center; gap:6px; cursor:pointer;
    line-height:1.3; font-size:13px; font-weight:500; border-radius:8px; min-height:34px; padding:7px 10px;
    transition:background .14s,color .14s; touch-action:manipulation;
  }
  & button:hover:not(:disabled),& select:hover { background:var(--rph-surface); color:var(--rph-text) }
  & button:disabled { cursor:default; opacity:.58 }
  & :focus-visible { outline:2px solid var(--rph-accent); outline-offset:-2px }
  & button.primary { color:#241b08; background:var(--rph-gold); font-weight:650; padding-inline:15px }
  & button.primary:hover:not(:disabled) { color:#1c1610; background:#eaba60 }
  & button.icon { height:36px; width:36px; flex:none; color:var(--rph-muted); font-size:22px; padding:0 }
  & input { width:100%; min-height:38px; background:var(--rph-bg); padding:8px 11px; border:var(--border); border-radius:8px }
  & select { color:var(--rph-muted); padding:5px 3px }
  & option { background:var(--rph-panel); color:var(--rph-text) }
  & ::placeholder { color:var(--rph-muted); opacity:1 }
  & :is(small,time,.subtle) { color:var(--rph-muted); font-size:12px }
  & [role=alert],& .notice { color:var(--rph-error); font-size:13px; max-height:7em; overflow:auto; padding:6px 0 }
  & .actions { display:flex; align-items:center; flex-wrap:wrap; gap:6px }
  & .actions button:not(.primary),& .gate form button { border:var(--border); background:var(--rph-surface) }
  & .section-title { color:var(--rph-muted); display:flex; justify-content:space-between; font-size:11px;
    font-weight:650; letter-spacing:.1em; text-transform:uppercase; margin:25px 0 9px }
  & .studio { display:grid; height:100%; grid-template-rows:minmax(0,1fr); grid-template-columns:minmax(0,1fr) }
  & .desktop { grid-template-columns:var(--left,264px) minmax(0,1fr) var(--right,324px) }
  & .desktop.inspector-collapsed { grid-template-columns:var(--left,264px) minmax(0,1fr) }
  & .conversation { position:relative; display:flex; flex-direction:column; min-height:0; min-width:0 }
  & .divider { position:absolute; top:0; bottom:0; width:8px; cursor:col-resize; touch-action:none; z-index:3 }
  & .divider.left { left:-4px }
  & .divider.right { right:-4px }
  & .divider:hover { background:color-mix(in srgb,var(--rph-accent) 30%,transparent) }
  & .library,& .inspector { min-width:0; min-height:0; overflow-y:auto; background:var(--rph-panel); padding:0 18px 24px }
  & .desktop .library { border-right:var(--border) }
  & .desktop .inspector { border-left:var(--border) }
  & .brand { display:flex; align-items:center; gap:9px; font-weight:620; font-size:16px; letter-spacing:-.03em; min-height:64px }
  & .brand span,& .ornament { font-size:29px; font-weight:400; color:var(--rph-accent); line-height:1 }
  & .new-session { margin:12px 0 }
  & .new-session > button { width:100%; min-height:39px }
  & .new-session .actions { margin-top:8px; justify-content:flex-end }
  & .search { font-size:13px }
  & .session-list { max-height:42vh; overflow-y:auto }
  & .nav-list,& .session-list { display:grid; gap:4px }
  & .nav-list > button { width:100%; justify-content:flex-start; gap:10px; text-align:left;
    padding:9px; min-height:38px; font-weight:450 }
  & .session-row { width:100%; display:flex; flex-direction:column; align-items:stretch; justify-content:flex-start;
    gap:3px; text-align:left; padding:9px 10px; min-height:42px; font-weight:450 }
  & .session-row-top { display:flex; align-items:center; gap:7px; min-width:0; width:100% }
  & .session-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:520 }
  & .session-date { flex:none; font-size:11px; color:var(--rph-muted); font-variant-numeric:tabular-nums }
  & .session-preview { font-size:12px; color:var(--rph-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
    width:100%; line-height:1.35 }
  & .nav-list small { margin-left:auto }
  & .nav-list button[aria-pressed=true],& button[aria-current=page],& .modes button[aria-pressed=true] {
    color:var(--rph-accent); background:var(--rph-tint) }
  & .avatar { display:grid; place-items:center; background:var(--rph-surface); color:var(--rph-muted);
    width:24px; height:24px; border-radius:50%; flex:none; font:15px var(--serif) }
  & .dot,& .pulse { display:inline-block; width:7px; height:7px; border-radius:100%; flex:none; background:var(--rph-muted) }
  & .working .pulse,& .pulse { background:var(--rph-live) }
  & .status { display:inline-flex; align-items:center; color:var(--rph-accent); font-size:12px; gap:6px; flex:none }
  & .status.working { color:var(--rph-live); padding:2px 9px; border-radius:20px; background:color-mix(in srgb,var(--rph-live) 12%,transparent) }
  & .status.failed { color:var(--rph-error) }
  & .failed .dot,& .dot.failed { background:var(--rph-error) }
  & .chrome { height:60px; padding:0 24px; display:flex; align-items:center; gap:10px; flex:none; border-bottom:var(--border) }
  & .heading { flex:1; min-width:0; display:flex; align-items:center; gap:8px }
  & .heading h1 { font-size:16px; font-weight:600; letter-spacing:-.024em; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
  & .rename-btn { width:28px; height:28px; min-height:28px; font-size:14px; opacity:.65 }
  & .rename-btn:hover { opacity:1 }
  & .rename-form { flex:1; max-width:340px }
  & .rename-form input { min-height:32px; padding:4px 9px; font-size:15px; font-weight:600 }
  & .tasks-pill { font-size:12px; color:var(--rph-accent); background:var(--rph-tint); padding:4px 10px; border-radius:20px; white-space:nowrap }
  & .actor,& .badges { font-size:12px; color:var(--rph-muted); max-width:30%; max-height:40px; overflow:auto }
  & .actor { padding:3px 10px; border:var(--border); border-radius:20px }
  & .fallback-body { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:12px; padding:24px; text-align:center }
  & .reader { flex:1; position:relative; min-height:0 }
  & .transcript { height:100%; overflow:auto; overflow-anchor:none; overscroll-behavior:contain; padding:0 30px }
  & .pages { margin:auto; max-width:72ch; font-size:16px; padding:16px 0 24px }
  & [data-index] { display:flow-root; min-height:40px }
  & .turn { padding:16px 0; min-width:0 }
  & .byline { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:4px 12px;
    color:var(--rph-accent); font-size:13px; font-weight:600; margin-bottom:8px }
  & .byline-main { display:inline-flex; align-items:center; gap:7px; min-width:0 }
  & .byline .provenance { font-weight:400; font-size:11.5px; color:var(--rph-muted); font-variant-numeric:tabular-nums }
  & .byline time { font-weight:400; font-size:11.5px; font-variant-numeric:tabular-nums }
  & .user { display:flex; flex-direction:column; align-items:flex-end }
  & .user .byline { color:var(--rph-muted); justify-content:flex-end }
  & details.thinking { margin:0 0 12px; background:color-mix(in srgb,var(--rph-surface) 65%,transparent);
    border:var(--border); border-left:2px solid var(--rph-accent); border-radius:10px; padding:8px 13px; font-size:13px }
  & details.thinking > summary { color:var(--rph-muted); font-weight:550; font-size:12.5px; list-style:none;
    display:flex; align-items:center; gap:6px }
  & details.thinking > summary::before { content:"▸"; font-size:11px; color:var(--rph-accent); transition:transform .14s }
  & details.thinking[open] > summary::before { transform:rotate(90deg) }
  & .thinking-body { margin-top:8px; padding-top:8px; border-top:var(--border); color:var(--rph-muted) }
  & .thinking-body .prose { font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif; color:var(--rph-muted) }
  & .bubble { background:var(--rph-bubble); border-radius:15px 4px 15px 15px; padding:12px 17px;
    max-width:88%; line-height:1.55; white-space:pre-wrap; font-size:15px }
  & .prose { font:18px/1.65 var(--serif); max-width:72ch }
  & .prose > * + * { margin-top:.8em }
  & .prose p { white-space:pre-wrap }
  & .prose :is(h2,h3,h4) { font-weight:550; line-height:1.25; margin-bottom:.45em; letter-spacing:-.025em }
  & .prose h2 { font-size:1.65em }
  & .prose h3 { font-size:1.35em }
  & .prose :is(ul,ol) { padding-left:1.4em }
  & code,& pre { font:13px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace; background:var(--rph-surface);
    padding:2px 5px; border-radius:5px; color:var(--rph-text) }
  & pre { padding:12px 14px; white-space:pre-wrap; overflow:auto; max-width:100%; max-height:22em }
  & pre code { padding:0 }
  & .event { color:var(--rph-muted); text-align:center; font-size:12px; padding:12px 0 }
  & .event .prose { text-align:left; font-size:16px; margin-top:10px }
  & .event summary { display:inline-block; border:var(--border); border-radius:20px; padding:4px 12px }
  & summary { cursor:pointer }
  & .tool-steps { display:grid; gap:8px; margin-top:10px }
  & details.tool,& .task { background:var(--rph-panel); border:var(--border); border-radius:10px; padding:9px 13px; font-size:13px }
  & details.tool-step > summary { display:flex; align-items:center; justify-content:space-between; gap:10px; list-style:none }
  & details.tool-step > summary::before { content:"▸"; font-size:11px; color:var(--rph-muted); margin-right:2px }
  & details.tool-step[open] > summary::before { content:"▾" }
  & .tool-title { flex:1; min-width:0; font-weight:520; color:var(--rph-text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  & .tool-status { flex:none; font-size:11.5px; color:var(--rph-live) }
  & .tool-status.warn { color:var(--rph-accent) }
  & .tool-status.err { color:var(--rph-error) }
  & .tool-body { margin-top:10px; display:grid; gap:8px }
  & .tool-result-preview { font-size:13px; color:var(--rph-muted); white-space:pre-wrap; max-height:10em; overflow:auto;
    background:var(--rph-bg); padding:8px 10px; border-radius:7px; border:var(--border) }
  & details.tool-raw { font-size:12px; color:var(--rph-muted) }
  & details.tool-raw > summary { font-size:12px; color:var(--rph-muted) }
  & details.tool pre { margin-top:8px }
  & .task { margin:8px 0; padding:4px }
  & .task > button { width:100%; justify-content:space-between; flex-wrap:wrap }
  & .task small { color:var(--rph-live) }
  & .reader.nested { height:280px; background:var(--rph-bg); border-radius:8px; overflow:hidden }
  & .nested .transcript { padding:10px 12px; scroll-padding-block:10px }
  & .nested .pages { padding:6px 0 12px }
  & .nested .turn { padding:10px 0 }
  & .nested .prose,& .nested .bubble { font-size:15px }
  & .jump,& .banner { position:absolute; z-index:2; bottom:14px; left:50%; transform:translateX(-50%);
    border:var(--border); background:var(--rph-surface); box-shadow:0 5px 18px var(--rph-shadow);
    border-radius:25px; padding:9px 16px; white-space:nowrap }
  & .banner { bottom:auto; top:65px; white-space:normal }
  & .more { display:flex; margin:6px auto; color:var(--rph-accent); border:var(--border) }
  & .empty { text-align:center; padding:clamp(24px,15vh,160px) 0 16px; color:var(--rph-muted); font-size:14px }
  & .nested .empty { padding:32px 0 }
  & .empty h2,&.landing h1 { font:normal 32px/1.4 var(--serif); color:var(--rph-text); margin:7px 0 }
  &.landing { display:flex; flex-direction:column; justify-content:center; align-items:center; padding:20px; text-align:center }
  &.landing .new-session { width:min(280px,100%) }
  & .compose-wrap,& .gates { width:100%; margin:0 auto; padding:0 22px; max-width:820px; min-width:0; border:none }
  & .compose-wrap { padding-bottom:max(20px,env(safe-area-inset-bottom)); padding-top:6px }
  & .composer { border:1px solid var(--rph-line); border-radius:17px; background:var(--rph-panel);
    box-shadow:0 4px 20px var(--rph-shadow); padding:10px 11px }
  & .composer:focus-within { border-color:var(--rph-accent) }
  & .writing { display:flex; align-items:flex-start; gap:5px }
  & textarea { display:block; width:100%; resize:none; padding:7px 8px; font-size:16px; line-height:1.5; max-height:23dvh }
  & textarea:focus-visible { outline:none }
  & .toolbar,& .send-controls,& .modes,& .queued { display:flex; gap:5px; flex-wrap:wrap; align-items:center }
  & .toolbar { margin-top:8px; color:var(--rph-muted) }
  & .toolbar button:not(.primary),& .toolbar select { font-size:12px; padding-inline:6px; width:auto }
  & .toolbar button:not(.primary):hover { background:var(--rph-bg) }
  & .model { max-width:min(100%,30ch); text-align:left; border:var(--border); background:var(--rph-surface); color:var(--rph-text) }
  & .model-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  & .effort-select { border:var(--border); background:var(--rph-surface); color:var(--rph-text); padding:5px 8px }
  & .send-controls { margin-left:auto }
  & .stop { color:var(--rph-error) }
  & .meter { font-variant-numeric:tabular-nums; font-size:12px; gap:6px; color:var(--rph-muted); white-space:nowrap }
  & .ring { width:14px; height:14px; border-radius:50%; flex:none;
    background:conic-gradient(var(--rph-accent) var(--used),var(--rph-line) var(--used));
    mask:radial-gradient(circle,transparent 41%,black 45%) }
  & .modes { margin-bottom:5px }
  & .modes button,& .choice { border-radius:30px }
  & .queue { max-height:14dvh; overflow:auto }
  & .queued { border-radius:14px; padding:3px 8px 3px 13px; margin-bottom:5px; background:var(--rph-surface); font-size:12px }
  & .queued strong { color:var(--rph-accent); padding-right:6px }
  & .queued span { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
  & .queued button { font-size:14px }
  & .gates { max-height:42dvh; overflow:auto; flex-shrink:1 }
  & .gates-summary { position:sticky; top:0; z-index:1; display:flex; justify-content:space-between; align-items:center;
    gap:8px; padding:6px 10px; margin-bottom:6px; border-radius:8px; background:var(--rph-surface);
    border:var(--border); font-size:12px; font-weight:600; color:var(--rph-accent) }
  & .gates-summary small { font-weight:400; color:var(--rph-muted) }
  & .gate { margin:8px 0; padding:14px; border:var(--border); border-left:3px solid var(--rph-gold);
    background:var(--rph-panel); border-radius:10px }
  & .gate > * + * { margin-top:8px }
  & .gate form { display:flex; gap:8px; align-items:center }
  & .gate form input { flex:1; min-width:0 }
  & .gate form button { flex:none; white-space:nowrap; padding-inline:14px }
  & .tabs { display:flex; gap:3px; align-items:center; position:sticky; top:0; background:var(--rph-panel);
    z-index:1; min-height:60px; border-bottom:var(--border); margin-bottom:15px }
  & .tabs button:not(.inspector-close) { flex:1; color:var(--rph-muted) }
  & .tabs .inspector-close { flex:none; width:32px; height:32px; min-height:32px; font-size:18px }
  & .tabs [aria-pressed=true] { background:var(--rph-surface); color:var(--rph-text) }
  & .rooms-inspector .room-empty { padding:16px 4px; line-height:1.5 }
  & .rooms-inspector .back-rooms { margin-bottom:10px; border:var(--border); background:var(--rph-surface) }
  & .inventory .section-title:first-child { margin-top:14px }
  & .inv-hint { margin:0 0 12px; line-height:1.45 }
  & .confirm-fresh { display:inline-flex; gap:6px; flex-wrap:wrap; align-items:center }
  & .usage { color:var(--rph-muted); font-size:13px; font-variant-numeric:tabular-nums }
  & .usage strong { font-weight:530; font-size:22px; color:var(--rph-text); letter-spacing:-.03em }
  & progress { display:block; width:100%; appearance:none; border:none; height:6px; margin:10px 0 12px; accent-color:var(--rph-gold) }
  & progress::-webkit-progress-bar { background:var(--rph-line); border-radius:5px }
  & progress::-webkit-progress-value { background:var(--rph-gold); border-radius:5px }
  & .inventory ul { padding:0; list-style:none }
  & .inventory li { border-top:var(--border); display:grid; gap:5px; padding:10px 0; font-size:13px }
  & .inventory li.omitted { opacity:.7 }
  & .inv-head { display:flex; align-items:center; flex-wrap:wrap; gap:6px }
  & .inv-badge { font-size:11px; font-weight:600; padding:2px 7px; border-radius:5px; background:var(--rph-surface); color:var(--rph-text) }
  & .inv-badge.user { color:var(--rph-text); background:var(--rph-bubble) }
  & .inv-badge.assistant { color:var(--rph-accent); background:var(--rph-tint) }
  & .inv-badge.tool { color:var(--rph-live); background:color-mix(in srgb,var(--rph-live) 14%,transparent) }
  & .inv-badge.summary { color:var(--rph-accent); background:var(--rph-surface); border:var(--border) }
  & .inv-badge.speech { color:var(--rph-text); background:color-mix(in srgb,var(--rph-accent) 18%,transparent) }
  & .inv-tokens { margin-left:auto; font-size:12px; color:var(--rph-muted); font-variant-numeric:tabular-nums }
  & .inv-dropped { color:var(--rph-error); font-size:11px; font-weight:600 }
  & .inv-preview { font-size:12.5px; color:var(--rph-text); opacity:.86; line-height:1.4;
    display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden }
  & .inv-foot { display:flex; align-items:center; justify-content:space-between; gap:8px }
  & .inv-id { font-size:11px; color:var(--rph-muted) }
  & .inventory li button { color:var(--rph-accent); padding:4px 8px; min-height:28px; font-size:12px; border:var(--border) }
  & .inventory [data-fidelity] { color:var(--rph-live); padding:2px 6px; border-radius:5px; background:var(--rph-surface) }
  & .inventory [data-fidelity=missing] { color:var(--rph-error) }
  & .inventory [data-fidelity=reference] { color:var(--rph-muted) }
  & .inventory [data-fidelity=required_outlined] { color:var(--rph-accent) }
  & .room { padding:12px 0; white-space:pre-wrap }
  & .room p { margin-bottom:10px }
  & dialog { color:var(--rph-text); background:var(--rph-panel); border:none; margin:auto; padding:0 }
  & dialog::backdrop { background:#03050899 }
  & dialog header,& dialog footer { display:flex; align-items:center; justify-content:space-between;
    gap:10px; flex:none; border-bottom:var(--border); padding:10px 16px; min-height:52px }
  & dialog footer { border-bottom:none; border-top:var(--border); color:var(--rph-muted); font-size:13px;
    padding-bottom:max(12px,env(safe-area-inset-bottom)) }
  & .draft[open] { display:flex; flex-direction:column; width:100%; max-width:none; height:100dvh; max-height:none;
    padding-top:env(safe-area-inset-top); background:var(--rph-bg) }
  & .draft textarea { flex:1; min-height:0; max-height:none; margin:0 auto; padding:28px; font:19px/1.65 var(--serif); max-width:76ch }
  & .model-sheet { border-radius:14px; border:var(--border); padding:20px; width:min(360px,94vw) }
  & .model-sheet label { display:block; margin:12px 0; color:var(--rph-muted) }
  & .drawer { height:100dvh; max-height:none; width:min(360px,90vw); max-width:none; margin:0 auto 0 0;
    padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom) }
  & .drawer > div { display:flex; height:100%; flex-direction:column }
  & .drawer.inspector { margin:0 0 0 auto }
  & .mobile .chrome { height:52px; padding:0 8px; gap:6px; background:var(--rph-panel) }
  & .mobile .heading { gap:6px }
  & .mobile h1 { font-size:15px }
  & .mobile .rename-btn { width:26px; height:26px; min-height:26px; font-size:13px }
  & .mobile .badges { max-width:22% }
  & .mobile .chrome .meter { padding-inline:5px }
  & .mobile .transcript { padding:0 16px }
  & .mobile .pages { padding-top:7px }
  & .mobile .turn { padding-block:12px }
  & .mobile .byline .provenance { flex-basis:100%; font-size:11px }
  & .mobile .prose { font-size:17px }
  & .mobile .bubble { max-width:94% }
  & .mobile .compose-wrap,& .mobile .gates { padding-inline:10px }
  & .mobile .compose-wrap { padding-bottom:max(10px,env(safe-area-inset-bottom)) }
  & .mobile .composer { padding:6px 8px }
  & .mobile .toolbar { gap:4px }
  & .mobile .toolbar .meter { display:none }
  & .mobile .toolbar button,& .mobile .toolbar select { min-height:40px }
  & .mobile .primary { padding-inline:13px }
  & .mobile .model { max-width:44% }
  & .mobile .drawer input { font-size:16px }
}
@media (prefers-reduced-motion:no-preference) {
  .rph .drawer[open] { animation:rph-slide .18s ease-out }
  .rph .drawer.inspector { --from:100% }
  .rph .pulse { animation:rph-pulse 1.25s infinite alternate }
}
@keyframes rph-slide { from { transform:translateX(var(--from,-100%)) } }
@keyframes rph-pulse { to { opacity:.4 } }
`;

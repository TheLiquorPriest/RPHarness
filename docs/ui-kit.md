# Client SDK (`rp-harness/client`) & Preact 11 Web Chat UI Kit (`rp-harness/ui`)

## 1. Framework-Agnostic Client (`rp-harness/client` / `rp-harness/sdk`)

Zero `preact`, zero DOM-only globals, and zero `node:` imports — runs identically in browsers, Bun `1.4.5+`, and Node `v22.23+`.

```ts
import { connectRphDaemon } from "rp-harness/client";

const catalog = await connectRphDaemon({ url: "http://127.0.0.1:7892" });
const created = await catalog.createSession({ title: "Chapter I" });
const session = await catalog.openSession(created.id);

const unsub = session.subscribe(() => {
  const snap = session.getSnapshot();
  console.log(snap.status, snap.pendingApprovals.length);
});

await session.submit({ text: "Open the lantern shutter." });

// Zero-polling live watch for any subagent or non-lead actor conversation:
const child = await session.openChild(childConversationId);
// ...
await child.close();
unsub();
await session.close();
await catalog.close();
```

- `session.transcript` wraps Pi Durable's `ConversationTranscript` (`getSnapshot()`, `subscribe()`, `loadEarlier()`, `fillGap(gap)`).
- Queued Steer / Follow-up submissions withdraw cleanly via `session.abort({ conversationId, submissionId })`.

## 2. Embeddable Preact 11 UI Kit (`rp-harness/ui`)

Mount into any DOM host (RPE web app, Lumiverse drawer, Shadow DOM, React/Vue/Svelte wrapper):

```ts
import { mountRphChat } from "rp-harness/ui";

const unmount = mountRphChat(containerEl, {
  client: session,
  theme: "dark", // "dark" | "light" | Record<string, string> CSS variables
  slots: {
    renderToolCard: (entry, snap) => null,
    renderApprovalPreview: (approval, snap) => null,
    renderHeaderBadges: (snap) => null,
    renderRoomStage: (room, snap) => null,
  },
});
```

- **`O(visible)` Virtualized Transcript:** Renders only the visible viewport slice (`<= 45` DOM rows even across 2,500+ entries) with measured row heights, anchored scroll on `loadEarlier()`, gap loading, sticky auto-scroll, and a floating `"Jump to latest"` pill.
- **Writer-Grade Composer:** Auto-growing textarea, full-screen drafting sheet modal (`Expand draft`), withdrawable & editable `pi.inbox` Steer / Follow-up pills, Stop/Continue, Model & Thinking Effort picker, live Context Window meter, and inline Approval & Question cards (with multi-decision summary & scroll cue).
- **Divergent Layouts:** Compact `48px` 1-row top chrome + slide-over sheets on Mobile / `440px` Drawer (`< 1024px`) vs resizable 3-pane Writing Studio on Desktop (`>= 1024px`).
- **Standalone SPA:** Mounted automatically on `createRphDaemon` at `GET /` (`GET /assets/rph-app.js` + `/chord`) with zero opt-in flags.

# Web studio and UI kit

Open the URL printed by `rph serve` to use the standalone studio. Applications can mount the same Preact 11 interface with `rp-harness/ui` or build their own view over `rp-harness/client`.

## A 30-second multiplex tour

Use an existing multi-seat session or [create the example below](#create-a-review-session). In the example, an editor and a reviewer share a draft room. Only the editor can see the private notes.

1. In **Participants**, choose **View as: Reviewer**. The shared draft stays visible. The private notes and the editor's outline disappear. The studio requests `readMultiplexView({ id, viewerSeatId })` for that seat.
2. Select the editor again. The room list and outline return. Rooms carry **Public**, **Private Whisper**, **Backstage** or **Artifact / Ruling** labels. The coordination strip shows who is working, who is waiting for a reply and which seats need attention.
3. In **Details**, choose **Fork rehearsal**. The lineage label changes to **Rehearsal**. This copy-on-write branch starts at the original's current sequence. Changes stay in the rehearsal until you choose **Promote artifacts**. To leave the original untouched, choose **Discard rehearsal** and confirm.

Previewing another seat changes what you can inspect. Use **Exit preview** to return to your own conversation, draft and decisions. A faulted external seat has a **Retry** control.

### Create a review session

Start `rph serve --port 7892 --data-dir .rph-demo --faux "Ready"`. Run this JavaScript as an ES module in a project with `rp-harness` installed. It creates a session, posts two passive messages and prints the studio link. It needs no model credentials.

```js
import { connectRphDaemon } from "rp-harness/client";

const url = "http://127.0.0.1:7892";
const catalog = await connectRphDaemon({ url });
try {
  const { id } = await catalog.createSession({ title: "Review the draft" });
  const session = await catalog.openSession(id);
  try {
    await session.ensureActor({ id: "lead", name: "Editor" });
    await session.registerSeat({ id: "reader", name: "Reviewer", kind: "human" });
    for (const [roomId, archetype, members, text] of [
      ["draft", "public", ["lead", "reader"], "The bridge opened at dawn."],
      ["notes", "private", ["lead"], "Check the opening time."],
    ]) {
      await session.createChannel({ id: roomId, archetype, members });
      const room = await session.openRoom(roomId);
      try {
        await room.postMessage({ actorId: "lead", text, delivery: "passive" });
      } finally {
        await room.close();
      }
    }
    const result = await session.mutateArtifact({
      id: "outline", action: "create", kind: "Outline", membrane: { allowSeats: ["lead"] },
    });
    if (!result.ok) throw new Error(result.error);
    console.log(url + "/?mode=studio&session=" + id);
  } finally {
    await session.close();
  }
} finally {
  await catalog.close();
}
```

## Choose a layout

The standalone app accepts `?mode=studio` and `?session=ID`. The `RphChat` and `RphStandaloneApp` components accept `mode="assistant" | "actor" | "studio"`.

| Mode | When to use it |
| --- | --- |
| `assistant` | One conversation with the composer, context and tasks. The room and participant lists stay hidden. |
| `actor` | Focus on a named speaker and switch between conversations. The desktop inspector starts collapsed. |
| `studio` | Browse the library, inspect participants and rooms, and manage rehearsals. This is the default. Use the catalog-backed standalone mount for the full set of controls. |

At desktop widths of at least 1024px, the studio can show a resizable library, center pane and inspector. Narrower hosts use a single main pane, 54px mobile chrome plus the top safe-area inset, and slide-over drawers for the library and inspector. The library stays accessible while the selected session loads.

The transcript renders a visible slice and loads older entries as you scroll. Open **Thought process** for recorded thinking or expand a tool step to inspect the call and its result. The byline uses the connection, model and effort recorded for that reply. Changing the current model leaves earlier bylines intact.

Use **Steer** during a turn or **Follow-up** for the next one. The effort picker follows the selected model's capabilities. In **Context**, **Drop from memory** keeps the entry in history and **Restore** brings it back. **Compact now** summarizes older material. **Start fresh window** asks for confirmation.

## Embed the kit

`mountStandaloneApp` owns its catalog connection. Give the mount element a height and call the returned function when the view closes.

```js
import { mountStandaloneApp } from "rp-harness/ui";

const unmount = mountStandaloneApp(document.getElementById("studio"), {
  wsUrl: "ws://127.0.0.1:7892/chord",
  mode: "studio",
  slots: { renderSidebarHeader: () => "Review desk" },
});

window.addEventListener("pagehide", unmount, { once: true });
```

If your application already owns the catalog, use `mountRphChat(element, { client, mode: "assistant" })`. Obtain `client` with `await createReadPlaneSessionClient(catalog, id)` to open an idle session without a worker. The first write or active run upgrades it to a live watch and keeps the same transcript. On teardown, unmount the UI, unsubscribe your listeners and close the session client. Close the catalog when its last consumer is done.

### Host extension points

All seven `RphUiSlots` are optional. Each callback returns content for its own location. The `session` argument is a snapshot.

| Callback | Use |
| --- | --- |
| `renderSidebarHeader()` | Replace the library heading. |
| `renderHeaderBadges(session)` | Add badges beside the conversation title. |
| `renderToolCard(entry, session, pairedResults)` | Render the tool section. The optional map pairs call IDs with result entries. Return `null` to keep the built-in steps. |
| `renderApprovalPreview(approval, session)` | Show what an operation will change above its arguments and decision buttons. |
| `renderComposerAccessory(session)` | Add controls beside the composer. |
| `renderInspectorPanel(session)` | Add a panel to the inspector. |
| `renderRoomStage(room, session)` | Replace the selected room's message view. Return `null` for the standard view. |

A seat preview uses the projected room data and suppresses the owner's custom room stage. Keep host-specific content inside the appropriate slot. See [architecture](architecture.md) for the visibility rules.

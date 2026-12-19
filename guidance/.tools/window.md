---
description: Inspect the context window and visible rooms, or change which entries you carry.
doing: reviewing context
arguments:
  action: Choose list, let_go, bring_back or handoff.
  entryIds: Entry IDs to omit, restore or keep through a handoff.
  text: A replacement note for omitted entries or a summary for the handoff.
  open: One room ID or a list of room IDs to inspect.
  name: A single room to inspect.
  let_go: A list of entry IDs or names to omit. An entry can include a note.
  bring_back: A list of entry IDs or names to restore.
  handoff: A summary string or an object with a note and a list of entries to keep.
---
Call with no arguments to list context entries, their token counts and which ones you carry, along with rooms visible to you. Use `open` to inspect a room's members, revision and parts.

Use `let_go` to omit entries from later requests while preserving history. Use `bring_back` to restore eligible entries, including earlier entries in a branch. Use `handoff` to start a fresh context with a summary and selected entries. For examples, call `tool_search` with `guide` set to `window`.

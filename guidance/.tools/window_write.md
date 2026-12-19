---
description: Write one named part of a shared room.
doing: updating a room
arguments:
  window: The room ID returned by window.
  part: The name of the part to create or change.
  revision: The room revision you inspected.
  text: The entire new text of the part.
  old: For a targeted edit, the exact passage to replace.
  new: The replacement passage.
  all: Set to true to replace every match.
---
Use `window` with `open` to read the room. Send either the complete `text` or a pair of `old` and `new` strings. The old passage must occur once unless you set `all` to true. Pass the room revision you read to detect concurrent changes. On a conflict, reopen the room and review the latest text before editing.

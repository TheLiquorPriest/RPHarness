---
description: file_write's guide as the model is given it when it asks tool_search for it - everything file_write's description leaves out, where it writes and each op, with worked calls. Delete this file and the guide given is file_write's description with its arguments' words.
---
file_write changes one file where agents may write: the notes folder, and this turn's own folders. It says what changed and how large the file is now, and shows what the file now says: its text after a write or an append, the lines it changed, with their numbers, after an edit.

**path** - The file's path as the agents see the files, from the chat's folder.

**op** - What to do:
- write: make the file, or replace it whole; `text` is the text.
- append: add to its end, making it if needed; `text` is the text.
- edit: replace a piece of its text (`old`, exactly as it is in the file, and `new` in its place; with `all`, everywhere `old` is), or several places in one call with `edits` (a list of `{old, new}`, each matched once against the file as it stood before the call, with no overlap, and without `old`, `new` or `all` beside it; all apply or none). Line breaks match across `\n` and `\r\n` and are written in the file's first line break.
- delete: take the file away.

    file_write {"path": "notes/tides.md", "op": "write", "text": "High water at six.\n"}
    file_write {"path": "notes/tides.md", "op": "append", "text": "Low water at noon.\n"}
    file_write {"path": "notes/tides.md", "op": "edit", "old": "at six", "new": "at seven"}
    file_write {"path": "notes/tides.md", "op": "edit", "old": "water", "new": "tide", "all": true}
    file_write {"path": "notes/tides.md", "op": "edit", "edits": [{"old": "High tide", "new": "Spring tide"}, {"old": "at noon", "new": "at one"}]}
    file_write {"path": "notes/tides.md", "op": "delete"}

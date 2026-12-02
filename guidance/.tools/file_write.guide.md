---
description: file_write's guide as the model is given it when it asks tool_search for it - everything file_write's description leaves out, where it writes and each op, with worked calls. Delete this file and the guide given is file_write's description with its arguments' words.
---
file_write changes one file where agents may write: the notes folder, and this turn's own folders. It says what changed and how large the file is now, and shows what the file now says: its text after a write or an append, the lines it changed, with their numbers, after an edit.

**path** - The file's path as the agents see the files, from the chat's folder.

**op** - What to do:
- write: make the file, or replace it whole; `text` is the text.
- append: add to its end, making it if needed; `text` is the text.
- edit: replace a piece of its text; `old` is the text to replace, exactly as it is in the file, and `new` the text to put in its place. With `all`, the old text is replaced everywhere it is, not only once.
- delete: take the file away.

    file_write {"path": "notes/tides.md", "op": "write", "text": "High water at six.\n"}
    file_write {"path": "notes/tides.md", "op": "append", "text": "Low water at noon.\n"}
    file_write {"path": "notes/tides.md", "op": "edit", "old": "at six", "new": "at seven"}
    file_write {"path": "notes/tides.md", "op": "edit", "old": "water", "new": "tide", "all": true}
    file_write {"path": "notes/tides.md", "op": "delete"}

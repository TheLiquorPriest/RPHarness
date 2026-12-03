---
description: file_write as the model is told it - what the tool does, and what each of its arguments is. What it leaves out is its guide, file_write.guide.md.
doing: writing to a file
arguments:
  path: Its path, from the chat's folder.
  op: write, append, edit or delete.
  text: For write and append, the text.
  old: For edit, the text to replace, exactly as it is.
  new: For edit, the text in its place.
  all: For edit, everywhere it is.
---
Changes one file where agents may write (the notes folder, and this turn's own folders), says what changed and the file's size, and shows what the file now says. Its guide holds the paths it may write at and each op: tool_search with guide file_write.

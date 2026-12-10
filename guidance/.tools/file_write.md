---
description: file_write as the model is told it - what the tool does, and what each of its arguments is. What it leaves out is its guide, file_write.guide.md.
doing: writing to a file
arguments:
  path: Its path, from the chat's folder.
  op: write, append, edit or delete.
  text: For write and append, the text.
  old: For a single edit, the text to replace, exactly as it is.
  new: For a single edit, the text in its place.
  all: For a single edit, everywhere old is. Not used with edits.
  edits: For edit, several replacements in one call, each matched once against the file before the call, with no overlap; all apply or none. Given alone, without old, new or all.
  edits.old: The text to replace, exactly as it is in the file.
  edits.new: The text to put in its place.
---
Changes one file where agents may write (the notes folder, and this turn's own folders), says what changed and the file's size, and shows what the file now says. Its guide holds the paths it may write at and each op: tool_search with guide file_write.

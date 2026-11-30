---
description: reply_edit as the model is told it - what the tool does, and what each of its arguments is.
doing: mending the reply's draft
arguments:
  part: The name of the part to change, as write_reply named it.
  old: A passage of the part, exactly as it stands, to be replaced by new.
  new: What replaces old.
  all: True to replace every place old stands; without it old must stand once.
  text: The part's whole new text, in place of old and new.
---
Changes a part of this turn's reply draft in place, without having it written again: a passage and what replaces it, or the whole part. Use it where a word or a line is all the part wants; where it wants writing again, ask the writer for the part again with write_reply. The writer is shown what you changed the next time you ask it for anything. The answer shows the change where it now stands and names the file that holds the part whole.

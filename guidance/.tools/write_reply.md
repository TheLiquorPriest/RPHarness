---
description: write_reply as the model is told it - what the tool does, and what each of its arguments is. Its writer is the agent definition that the calling agent's own definition names in its `writer:` line.
doing: having the reply written
arguments:
  brief: What the writer is to tell in this call that it does not already hold - the point of view, what must and must not be said, what you want it to land; for a part, where it begins and where it stops.
  part: The name of the part of the reply this call writes (letters, digits, - and _). A name not used yet adds a part after the others; a name already used has that part written again in its place. Leave it out for a reply written in one piece.
  beats: The parts of the turn's plan that this part of the reply tells, each by its name. The writer is laid what stands for each. Left out, it is laid what stands for every part of the plan that no earlier part of the reply was given.
  attach: What to give the writer in full beside the brief, each by name, as delegate takes them - file:<path>, chat:history[...], lore:<id>, prompt:<name>, a thing of your own window by the name the window tool gives it (whole, even where you let it go), and reply:<part> or reply:* for the draft as it stands.
  live: True to send the whole reply to the player as it is written, with no draft to read first and no parts.
---
Hands the telling of the reply, or of one part of it, to your writer. The writer works on the prompt exactly as the chat application sent it, with the preset's own sampling and its prefilled start, and has of the turn only your brief and what you attach. One writer serves the whole turn: asked again, it goes on from what it wrote, and is shown what you changed in the draft since. Where your writer keeps a session of its own for the chat, it goes on from turn to turn: it holds what it wrote in the turns before, and is given each turn's prompt afresh. Such a writer may come back with a question in place of the part: then nothing was written, and you call write_reply for that part again with your answer in its brief.

Without live, what it writes is kept in this turn's reply draft under the part's name and comes back to you; nothing is shown to the player until you send the draft with reply_release. With live, the reply reaches the player as it is written, and what went out comes back to you.

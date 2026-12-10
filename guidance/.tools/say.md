---
description: say as the model is told it - what the tool does, and what each of its arguments is.
doing: speaking to another agent
arguments:
  to: Whom you speak to - a session as @ and its name, such as @gm or @character:Mara (a person's session by the person's name or id), the agent that leads the turn as @ and its definition, or a shared window by its name.
  text: What you say, in full. The one you speak to sees only this and what you attach.
  attach: What to give with your words in full, each by name, as delegate takes it (file:<path>, chat:history[-30:], lore:<id>, window:<name>). A session that plays a person is laid only what that person could read themselves; anything else is named to it and not laid, and you are told.
  hear: Into a window - the members your line wakes, each by name, by session, or owner for whoever owns the window. An empty list wakes nobody. Left out, it wakes the owner and every writer.
  wait: true to wait for the answer - the last words of the piece of work your words began, or in a window the words of each member they woke. A question back ends the wait early.
  wake: false to leave your words to be read when the session next works, waking nobody.
  urgent: true to put your words before a session at work at its next request, where they would otherwise wait for its next piece of work. Words someone waits on reach it so without this.
  for: The purpose of the piece of work your words begin, when the session's own files name purposes.
  leave: Names the session's own files give it, not to give this time.
---
Speaks to a session that goes on from its own work, or into a shared window. Words to a session at rest begin a piece of its work. A session at work is given words that someone waits on at its next request, and other words when it next works. Into a window, your words become a line of its conversation, before every member of it, and wake those you name in hear; a reader is never woken.

The answer says what became of your words: they were laid before the session at work, left for it, or woke it. Without wait, what it says back comes later as words said to you, which listen gives you. With wait, where the one you spoke to failed, the answer says so and why. Without wait, you are told the same in words when it happens.

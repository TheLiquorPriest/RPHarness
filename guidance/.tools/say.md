---
description: say as the model is told it - what the tool does, and what each of its arguments is.
doing: sending a message
arguments:
  to: A session such as @gm or @character:Mara, the lead as @ followed by its definition, a shared window by name, or the player as @player. A character's name or id reaches the session that plays that character.
  text: What you say, in full. The one you speak to sees only this and what you attach.
  attach: Give by name (file:<path>, chat:history[-30:], lore:<id>, window:<name>). Long texts may go as outlines. A session playing a person gets only what that person could read. Anything else is named but withheld, and you are told.
  hear: Into a window - the members your line wakes, each by name, by session, or owner for whoever owns the window. An empty list wakes nobody. Left out, it wakes the owner and every writer.
  wait: Set true to wait for a reply from the session, the members your line wakes in a window, or the player. A question back from a session ends the wait early.
  wake: false to leave your words to be read when the session next works, waking nobody.
  urgent: true to put your words before a session at work at its next request, where they would otherwise wait for its next piece of work. Words someone waits on reach it so without this.
  for: The purpose of the piece of work your words begin, when the session's own files name purposes.
  leave: Names the session's own files give it, not to give this time.
---
Speaks to a session that goes on from its own work, or into a shared window. Words to a session at rest begin a piece of its work. A session at work is given words that someone waits on at its next request, and other words when it next works. Into a window, your words become a line of its conversation, before every member of it, and wake those you name in hear; a reader is never woken.

The answer says who received your words at work, who woke and whose words are waiting. With wait, a failure comes back to this call. Otherwise listen gives you the answer or the reason the work failed.

Address the player as @player. Give the question in text and attach only what the player needs to see. With wait set to true, this call waits for the player’s answer. Go on lets you continue without an answer in words. If the question closes unanswered, leave the decision open. Without wait you learn only that your message is available. Omit hear, wake, urgent, for and leave when you speak to the player.

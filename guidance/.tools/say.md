---
description: say as the model is told it - what the tool does, and what each of its arguments is.
doing: speaking to another agent
arguments:
  to: Whom you speak to - a session as @ and its name, such as @gm or @character:Mara (a character's session by the character's name or id), the agent that leads the turn as @ and its definition, a shared window by its name, or the player, as @player.
  text: What you say, in full. The one you speak to sees only this and what you attach.
  attach: What to give with your words in full, each by name, as delegate takes it (file:<path>, chat:history[-30:], lore:<id>, window:<name>).
  wait: true to wait for the answer - the last words of the stretch your words began, or in a window the words of each member they woke. A question back ends the wait early. To @player, true waits for the player's own answer.
  wake: false to leave your words to be read at the session's next stretch of work, waking nobody. Into a window, true wakes its owner and its writers; left out, they read your words at their next stretch. A reader of a window is never woken.
  urgent: true to put your words before a session at work at its next step, rather than at its next stretch.
  for: The purpose of the stretch your words begin, when the session's definition names purposes.
  leave: Names the session's definition gives it, not to give this time.
---
Speaks to a session that goes on from its own work - one that remembers what it did before - or into a shared window. Words to an idle session begin a stretch of its work; a session at work takes ordinary words at its next stretch. Into a window, your words become a line of its conversation, and go to its owner and its writers; a reader sees them in the window. Without wait, the call answers at once with where your words wait, and the answer comes back later as words said to you, which listen gives you.

To @player, your words and what you attach are put before the player. With wait, the call waits until the player answers, and gives you the answer, or tells you that the player says go on, or that no answer came; without it, the call answers at once that your words were put before the player. wake, urgent, for and leave mean nothing there.

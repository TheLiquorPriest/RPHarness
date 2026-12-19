---
description: Wait for a room message.
doing: waiting for a message
arguments:
  room: The room ID to listen in. Omit it to use the first visible room that matches the sender filter.
  from: Limit messages to this participant ID.
  until: Optional deadline in milliseconds since the Unix epoch.
---
Receive a matching message or wait for one to arrive. Specify the room and sender when you need a particular reply. If the deadline passes, the result has status `expired`. To wait for a background task to finish, use `delegate_wait`.

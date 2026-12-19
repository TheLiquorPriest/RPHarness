---
description: Send a message to other members of a room.
doing: sending a message
arguments:
  to: One participant ID, a list of IDs, or * for the other participants in the room.
  room: The room ID. Omit it for a direct conversation with the named recipients.
  text: The message to deliver.
  attach: A list of attachments with a name and text. Each can include an outline and a required flag.
  wake: Set to false for delivery without starting work.
  urgent: Set to true to mark the message urgent.
---
Send a message to one or more participants. Use the exact IDs in the room roster. For example, in a team with @lead, @reviewer, @analyst and @human, a message to the reviewer uses `"to":"reviewer"` if the roster lists that ID as `reviewer`.

The result confirms the message. Use `listen` for replies or `ask_user` when you need a decision from the user. Include the contents of any attachment in `attach`. A name alone does not fetch a file.

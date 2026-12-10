---
description: reply_release as the model is told it - what the tool does, and what each of its arguments is.
doing: sending the reply
arguments:
  path: A file whose text is sent as the reply, whole. Leave it out to send the reply draft.
  through: The last part to send now, by its name - the draft's parts go out in their order, up to and with that one, and the rest stay in the draft for a later call. Leave it out to send the whole draft.
---
Sends the reply to the player: this turn's reply draft, its parts in the order they were first asked for, as one reply; or the text of a file. One reply goes out per turn. With through, the reply goes out part by part, in order, where the player's setting allows it: a part once out is not changed by this turn, so release one only when nothing still at work can change it. Between parts the reply stays open, and the last call sends the rest.

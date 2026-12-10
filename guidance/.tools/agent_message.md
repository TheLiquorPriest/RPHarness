---
description: agent_message as the model is told it - what the tool does, and what each of its arguments is.
doing: writing to another agent
arguments:
  agent: The name the agent goes by this turn, as the answer to delegate gave it, such as gm-1.
  message: What you tell it - the answer to its question, or what you want of it now.
  keep: true keeps the agent past this turn's reply, false lets it end when the reply goes out; left out, it stays as it was.
  for: A purpose of its own files to go on for - what they name for that purpose comes with the message, each item it does not have or whose text changed.
---
Sends a message to an agent started this turn. It goes on from where it stopped, with everything it had; if it asked a question, the message is the answer. What it says next comes back as the answer to this call; a long answer comes back as a receipt, with its start, and the whole in a file the receipt names.

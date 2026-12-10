---
description: delegate as the model is told it - what the tool does, and what each of its arguments is. What it leaves out is its guide, delegate.guide.md.
doing: giving another agent a task
arguments:
  agent: The name of the agent definition to start.
  brief: Its task, in full. It sees nothing of your conversation, only this and what you give it.
  attach: What to give it in full beside the task, each by name (file:<path>, chat:history[-30:], lore:<id>).
  plays: The character it plays, when it plays one.
  returns: What to send back, in a form you want.
  keep: true to keep the agent past this turn's reply.
  for: The purpose you start it for, when its own files name purposes.
  leave: Names its own files give it, not to give this time.
  wait: false to start it and go on - the call answers at once with the name it goes by, and its answer comes back later as words said to you, which listen gives you. Left out, the call holds until it is done.
  preview: true to start nobody and see what it would be given.
---
Starts another agent on a task, as its own files say. It works until it is done, and what it last says comes back as the answer to this call, with the name it goes by this turn; a long answer comes back as a receipt, with the whole of it in a file. If it stops to ask you something, its question comes back instead, and agent_message answers it. Started with wait false, it works beside you: it may speak to a session and be answered, it may answer whoever asked the question it was started for, and it may outlast the piece of work that started it. Where you play a person, what you start is an instance of your own definition and plays that person, whatever definition you name; the answer says so. Every argument in full is in its guide: tool_search with guide delegate.

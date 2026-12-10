---
description: task as the model is told it - what the tool does, and what each of its arguments is.
doing: splitting the work
arguments:
  agent: The agent definition every piece is an instance of; left out, your own.
  shared: What every piece is told, said once for all of them.
  wait: false to start the pieces and go on - the call answers at once with each piece's name, and each one's answer comes back later as words said to you, which listen gives you. Left out, the call holds until all have ended.
  pieces: The pieces, each an object - brief, what it is to do, in full; agent, another definition for this piece; attach, what it is handed by name, as delegate takes it, the names of your own window among them; fork, true to start it from your own work as it stands; keep, true to keep it past this turn's reply; plays, whom it plays, where you play nobody.
---
Starts every piece at once, each an agent with a window of its own, and answers once all of them have ended: for each piece the name it goes by this turn, how it ended, its answer, and what it used. A piece reads as you read: if you play a person, it is an instance of your own definition and plays that person. A piece that cannot start is named with why, and the others start. A list to work through goes in batches, a piece for each: each piece starts with its own batch and nothing of the others'. Its guide (tool_search with guide task) says what the other arguments do, and how to split work into parts that keep one set of names.

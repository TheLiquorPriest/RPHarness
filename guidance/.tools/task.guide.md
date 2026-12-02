---
description: task in depth - each of its arguments, what its answer holds and when a long answer is cut to a receipt, how a list is worked through in batches, and how to give work to parts that must keep one set of names.
---
task starts every piece at once, each an agent with a window of its own, and answers once all of them have ended. This guide takes its arguments one at a time, then its answer, then work over a list, then work given to parts whose names must agree.

## The arguments

`shared`: What every piece is told before its own brief, written once here.

`together`: true gives the pieces one notes file, named in each brief, which each of them reads and adds to; where there is no folder they may all write in, the answer says so and each works alone.

`agent`: The agent definition every piece is an instance of; left out, your own.

`pieces`: The pieces, each an object with these fields.

- `brief`: what it is to do, in full.
- `agent`: another definition for this piece.
- `attach`: what it is handed by name, as delegate takes it, the names of your own window among them.
- `for` and `leave`: as delegate takes them.
- `fork`: true to start it from your own work as it stands, an instance of your own definition. A fork holds everything you hold now, and the provider's cache serves it what you were sent.
- `keep`: true to keep it past this turn's reply so agent_message can reach it.
- `name`: a short name for it.
- `plays`: whom it plays, where you play nobody.
- `returns`: what its answer is to hold.

What `attach`, `for` and `leave` take is written out in delegate's guide, `tool_search {"guide": "delegate"}`.

A piece that is not a fork starts with nothing of your work but its brief, what you `attach` and what `shared` says, so write the brief as if to someone who has seen none of it. A fork already has your work, so its brief can be short.

    task {"shared": "The storm reaches Gannet Rock tonight.", "pieces": [{"brief": "Say what Wren knows of the storm.", "fork": true, "keep": true, "name": "wren"}, {"brief": "Rule whether the supply boat can land.", "name": "boat", "returns": "Yes or no, then one line on why."}]}

## What the answer holds

The answer comes once all the pieces have ended: for each piece the name it goes by this turn, how it ended, its answer cut to a receipt, the lines of the file that hold its whole answer, and what it used.

A receipt is the first part of a piece's answer. It says how many tokens the whole answer is and how many of them it shows. The whole answer is kept in a file, and the receipt names the file and the lines in it that hold that piece's answer; read those lines with your file tools when the part shown is not enough. A short answer is not cut, and comes whole. How long an answer may be before it is cut is a setting of the user's. Where your file tools do not reach the file, nothing is cut and each receipt holds its piece's whole answer.

## Work over a list

A list to work through goes in batches, a piece for each: each piece starts with its own batch and nothing of the others', and the notes file carries a short running note from one to the next.

    task {"shared": "For each entry in your batch, write one line on what it records and name the people in it.", "together": true, "pieces": [{"brief": "Entries 1 to 40.", "name": "batch 1"}, {"brief": "Entries 41 to 80.", "name": "batch 2"}, {"brief": "Entries 81 to 120.", "name": "batch 3"}]}

The notes file is for a short note that helps the next batch, such as how an odd entry was read. It is not the place for names, which are settled before the pieces start, as the next part says.

## Work given to parts whose names must agree

Some work gives each piece things to name: a subject, which is anything that gets an id and a title that other work then refers to, such as a person, a place or an entry. The pieces start at once and cannot see each other's work, so left to themselves they name the same subject twice under two ids, or two subjects under one id, and the whole will not agree with itself. Pieces whose answers never name the same thing need none of this. Where they do, one agent sets the names first and the pieces all use them.

That agent is you, the one who gives the work. Before you start any piece, set every name the work will use. Read the input and read what already stands, and for each subject settle its id and its title. A subject that already stands keeps the id and title it has. A subject you can see in the input that stands nowhere yet gets its id and title from you now. Write the whole list down once, each id with its title.

Then hand the list to every piece. A fork holds it already if you set the names in your own work, since a fork starts from your work as it stands and the provider's cache serves it what you were sent. A piece that is not a fork gets the list through `shared`, which says it once for all of them. Give each piece one batch, in its brief: its own part of the input, with nothing in it that belongs to another piece.

Tell every piece to use the names on the list and to invent none. When it finds a subject that has no name on the list, it does not name it: it returns it, saying what it found and where, and leaves the name to you. Ask for this in `returns`, so that every piece sends its unnamed findings in the same form.

    task {"shared": "These are the names for this work, and no piece invents another. Use each id and title as given: e-wren, Wren; p-gannet-rock, Gannet Rock; e-boat, the supply boat. When your batch holds a subject that is not on this list, do not name it: return it under the heading Unnamed, with what you found and where.", "pieces": [{"brief": "Entries 1 to 40.", "name": "batch 1", "returns": "What each entry holds, in the names above, then Unnamed."}, {"brief": "Entries 41 to 80.", "name": "batch 2", "returns": "What each entry holds, in the names above, then Unnamed."}]}

When the pieces have ended, the rest is yours. Give each subject that came back unnamed an id and a title, taking care that no id is used twice, that two findings of one subject get one name, and that each new name sits with the list as it stands. Then check the whole before you end: that every batch came back, that every subject is named once and in the id and title the list gives it, and that nothing a piece returned is left without a place.

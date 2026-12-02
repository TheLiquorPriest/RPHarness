---
description: archive_search as the model is told it - what the tool does, and what each of its arguments is.
doing: searching earlier sessions and records
arguments:
  query: The names and words to look for.
  stores: Only these stores, by name. Leave it out to search them all.
  limit: The most things to give.
  ref: The ref of something found, to read it instead of searching.
  how: With ref, how much of it - whole (its text in full, which is what it gives when you leave this out), part (some of its lines), or gist (its first line, since no store keeps a shorter form of a thing).
  start: With ref and how part, the first line to give, counted from 1. Leave it out to start at the first.
  end: With ref and how part, the last line to give. Leave it out for as many lines as one part holds.
---
Searches what the system keeps besides the chat and the lore - this chat's earlier sessions (the store `sessions`), databanks, the chat application's memory, summaries. Each thing found comes with its ref, its title and the words around the match. Given a ref, it reads that thing instead: in full, or as much of it as you ask for. What is not the whole ends with a line that says how much it is of how much.

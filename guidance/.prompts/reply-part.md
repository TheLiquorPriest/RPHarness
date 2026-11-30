---
description: What the turn's writer is sent each time write_reply asks it for the reply or a part of it, around the brief. For a writer made anew while the turn's reply draft already holds parts (a turn gone on with), the draft as it stands, each part under its name, as what it has written so far (draft, parts). What was changed in the draft since the writer last saw it, by someone other than the writer, each part in turn - a passage and what now stands in its place, every place it stood where all is set, or the part's whole new text (changed, edits, whole); this also goes before a message agent_message sends the writer. Then, where the call names a part, which part this is and whether it is written already (part, again), and the brief. A reply written in one piece names no part, and with nothing changed and no draft the brief goes as it is. What the call attaches follows, laid out by given.md. It lays these out; it asks for nothing the brief does not.
---
{{#draft}}
## What you have written of this reply so far

{{#parts}}
### {{name}}

{{text}}

{{/parts}}
{{/draft}}
{{#changed}}
## What was changed in the draft since you last saw it

{{#edits}}
{{#whole}}
The part {{part}} now reads, whole:

{{text}}
{{/whole}}
{{^whole}}
In the part {{part}}, "{{old}}" now reads "{{new}}"{{#all}}, everywhere it stood{{/all}}.
{{/whole}}

{{/edits}}
{{/changed}}
{{#part}}
## The part {{part}}{{#again}}, written again{{/again}}

{{#again}}
You wrote this part before. Write it again whole, to the brief below; until then, what you wrote of it, with the changes above, is what stands.

{{/again}}
{{/part}}
{{brief}}

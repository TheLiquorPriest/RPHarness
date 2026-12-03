---
description: How what others changed in the shared windows an agent holds open reaches it, after its work at its next call after they changed them - window by window, each change with who made it - a part mended, as each passage and what it became; a part written whole, as its new text; an amendment of a locked part, with its owner's reason; each line said; members added and removed. What the agent changed itself is not in it. It lays them out; it asks for nothing.
---
# Changed in your shared windows since you last looked

{{#windows}}
## {{name}}

{{#changes}}
{{#said}}
{{from}} said: {{text}}
{{/said}}
{{#edited}}
{{by}} {{#amended}}amended, as its owner (the reason: {{reason}}),{{/amended}}{{^amended}}mended{{/amended}} the part {{part}}:
{{#edits}}
- "{{old}}" is now "{{new}}"{{#all}}, everywhere it stood{{/all}}
{{/edits}}
{{/edited}}
{{#rewritten}}
{{by}} {{#amended}}amended, as its owner (the reason: {{reason}}),{{/amended}}{{^amended}}wrote{{/amended}} the part {{part}} whole:

{{text}}
{{/rewritten}}
{{#members}}
{{by}} changed who is in it:{{#added}} {{who}} joined as {{as}};{{/added}}{{#removed}} {{.}} left;{{/removed}}
{{/members}}

{{/changes}}
{{/windows}}

---
description: How a window lays out what an agent keeps when it hands off - its note, then each thing it keeps under its name, whole - which is its fresh window after its opening instructions; and a thing it brings back where its place in the window is gone, which comes after its work so far under its name. And how a shared window is laid out where an agent opens it into its window, or is given or handed it by name (window:<name>, window:<name>/<part>) - its name and life, its owner, writers and readers, what the agent is in it, its lock, each part whole under its name, what has been said in it, and the windows inside it. It lays them out; it asks for nothing.
---
{{#note}}
# Your handoff note

{{note}}

{{/note}}
{{#things}}
## {{name}}

{{text}}

{{/things}}
{{#window}}
{{#one_part}}
# The part {{one_part}} of the shared window {{name}}
{{/one_part}}
{{^one_part}}
# The shared window {{name}}
{{/one_part}}

It lasts {{#turn}}this turn{{/turn}}{{#scene}}the scene{{/scene}}{{#chat}}the chat{{/chat}}. Its owner: {{owner}}.{{#writers}} Writer: {{.}}.{{/writers}}{{#readers}} Reader: {{.}}.{{/readers}}{{#role}} You are its {{role}}.{{/role}}{{#locked}} Locked whole by {{locked_by}}.{{/locked}}

{{#parts}}
## {{name}}{{#locked}} (locked){{/locked}}

{{text}}

{{/parts}}
{{#said_count}}
## Said in it

{{/said_count}}
{{#said}}
{{#id}}[{{id}}] {{/id}}{{from}}: {{text}}
{{/said}}
{{#inside}}

Inside it: window:{{.}}
{{/inside}}
{{/window}}

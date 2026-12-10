---
description: How the words others said to a standing session since it last worked are laid out for it, at the start of each of its stretches; and for a turn's lead, at its first request, the words said to it while it was not at work. Each item says who said it, when, whether it is urgent, whether its speaker waits for an answer, the window it was said into, and what was handed with it; then the payloads, which reached it without asking anything. A speaker who waits is answered by the words the stretch ends with. It lays them out; it asks for nothing.
---
{{#words}}
## Said to you since you last worked

{{#items}}
### From {{#owner}}the player{{/owner}}{{^owner}}{{from}}{{/owner}}{{#window}}, into the window {{window}}{{/window}}, at {{at}}{{#urgent}} (urgent){{/urgent}}{{#waits}} (waits for your answer){{/waits}}{{#waited_before}} (in answer to words you waited on earlier){{/waited_before}}

{{text}}
{{#attached}}

#### Handed with it: {{name}}

{{text}}
{{/attached}}

{{/items}}
{{/words}}
{{#payloads}}
## What reached you without asking anything

{{#items}}
### From {{#owner}}the player{{/owner}}{{^owner}}{{from}}{{/owner}}{{#window}}, into the window {{window}}{{/window}}, at {{at}}{{#waited_before}} (in answer to words you waited on earlier){{/waited_before}}

{{text}}
{{#attached}}

#### Handed with it: {{name}}

{{text}}
{{/attached}}

{{/items}}
{{/payloads}}
{{#failed}}
## Work your words began that did not finish

{{#items}}
- {{to}}: {{#stopped}}it was stopped{{/stopped}}{{#limit}}it reached one of its limits{{/limit}}{{#failed}}it failed{{#why}}: {{why}}{{/why}}{{/failed}}{{#cut}}a restart cut it off{{/cut}}.{{#back}} Your words are back in its inbox.{{/back}}
{{/items}}

{{/failed}}
{{#hand}}
## Done to your window by another

{{#items}}
- {{#owner}}The player{{/owner}}{{^owner}}{{by}}{{/owner}} {{#let_go}}let these go for you: {{names}}{{/let_go}}{{#handoff}}handed you off to a fresh window, with this note: {{note}}{{/handoff}}{{#why}}. Why: {{why}}{{/why}}. Each thing comes back whole by its name.
{{/items}}

{{/hand}}
{{#waited}}
Whoever waits for your answer is given the words you end this piece of work with.
{{/waited}}

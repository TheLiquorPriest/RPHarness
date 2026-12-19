---
description: Summaries of delegated work and room messages.
format: lines
---
started: {{agent}} started background task {{taskId}}.
answered: {{agent}} returned an answer.
stopped: {{agent}} stopped before answering.{{#wrote}} Its last message was {{wrote}}{{/wrote}}
failed: {{agent}} could not finish.{{#why}} {{why}}{{/why}}
heard: {{from}}{{#window}} in {{window}}{{/window}}{{#urgent}} (urgent){{/urgent}} — {{text}}

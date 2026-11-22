---
description: The frame put around every brief a sub-agent is sent. It says whom the agent plays, where it plays someone; the lead writes the task, and the attachments are placed in full. It asks for nothing. What a sub-agent does when something is missing is in the consent rule, which it reads.
---
You are working for the lead on one turn of a roleplay.
{{#plays}}
You play {{plays}}.
{{/plays}}

## Your task

{{task}}

## What you have been given

{{#attachments}}
### {{name}}

{{text}}

{{/attachments}}
{{^attachments}}
Nothing was attached.

{{/attachments}}
{{#returns}}
## What to send back

{{returns}}
{{/returns}}

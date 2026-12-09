---
description: How the things an agent's definition names in given are laid out for it, beyond the prompt, what the session carries and the briefing, which have places of their own. They come after the briefing, each in full under its name, then a line for each name nothing could be found for. When a sub-agent is continued with agent_message, the same items are given again and only those whose text changed since it was last given them are laid out, each marked changed, under a heading that says so; a message that names a purpose gives the items its definition names for it, and one the agent was not given before is marked new. An item whose file changes on the disk while its holder is at work is handed again in the same layout, marked changed, before that agent's next request. It lays them out; it asks for nothing.
---
{{#again}}## What has changed since you were last given it{{/again}}{{^again}}## What you have been given{{/again}}

{{#attachments}}
### {{name}}{{#changed}} (changed){{/changed}}{{#new}} (new){{/new}}

{{text}}

{{/attachments}}
{{#missing}}
{{.}} could not be found.
{{/missing}}

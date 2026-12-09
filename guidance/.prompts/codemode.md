---
description: What an agent that holds codemode is told in its opening of the tools its scripts can call - its own, but for those that act on its own conversation. Each tool that gives data is listed with its name in a script and its declaration, which says what a call of it resolves to, as many as the setting codemode.listedTokens holds (none - all), and the rest are named in one line (unlisted). A tool that gives text is not listed, and one whose name in a script differs from its own is named (renamed). Take the part out and the agent is told nothing of its scripts' tools here.
---
## Your tools in a script

A script run with `codemode` calls your tools as `await tools.<name>(arguments)`. A tool listed below gives data, as its declaration says; a call of any other resolves to its answer as text. `await describeTool(name)` gives any tool's declaration whole.
{{#renamed}}
- `{{name}}` is `tools.{{id}}` in a script.
{{/renamed}}
{{#listed}}

### `{{id}}`{{#differs}} (`{{name}}`){{/differs}}
```ts
{{declaration}}
```
{{/listed}}
{{#unlisted}}

These give data too and are not listed here: {{unlisted}}. `await describeTool(name)` gives each one's declaration.
{{/unlisted}}

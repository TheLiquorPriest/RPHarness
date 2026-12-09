---
description: "WORDS: stand-ins, Pi's English, to be replaced. What an agent that holds codemode is told, in its opening, of the tools its scripts can call: the agent's own, but for codemode itself. Each tool that gives data (listed) is given by its id in a script, its own name where that differs (renamed), and its declaration, which says what a call of it resolves to; as many as the setting codemode.listedTokens holds, in the order held (none: all). Those it does not hold are named in one line (unlisted, their ids joined by commas). A tool that gives text is not listed: the head says what a call of one resolves to and how any declaration is read whole, and a tool of them whose id in a script differs from its name is named (renamed: id, name). Take the part out and the agent is told nothing of its scripts' tools here."
---
## Code mode

Tools scripts can call (`await tools.<name>(args)`). A tool not listed here resolves to its text output; `await describeTool(name)` gives any tool's declaration.
{{#renamed}}
- `{{name}}` is `tools.{{id}}`.
{{/renamed}}
{{#listed}}

### `{{id}}`{{#differs}} (`{{name}}`){{/differs}}
```ts
{{declaration}}
```
{{/listed}}
{{#unlisted}}

Some tools are not listed here: {{unlisted}}. Use `describeTool(name)` for each one's declaration.
{{/unlisted}}

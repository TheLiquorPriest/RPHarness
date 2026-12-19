---
description: Describe available tool bindings and declarations for QuickJS scripts.
---
## Tools available in scripts

Call tools with `await tools.<name>(args)`. Use `await api(name)` to inspect a declaration or `await searchTools(query)` to find tools by purpose.
{{#renamed}}
- Use `tools.{{id}}` for `{{name}}`.
{{/renamed}}
{{#listed}}

### `{{id}}`{{#differs}} (`{{name}}`){{/differs}}

```ts
{{declaration}}
```
{{/listed}}
{{#unlisted}}

Use `await describeTool(name)` to inspect any of these additional tools.

{{unlisted}}
{{/unlisted}}

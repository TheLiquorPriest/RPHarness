---
description: Run JavaScript that calls tools available to this conversation.
doing: running a script
arguments:
  code: Plain JavaScript for the body of an async function, without a code fence.
---
Use QuickJS to combine tool calls and return selected results. Discover available tools with `await searchTools("query")` and inspect a tool with `await describeTool(name)`. Call it using the declared name, for example `await tools.file_read({path: "notes/brief.md"})` when that tool is available. Scripts have no direct access to the file system or network.

Await each result you need. Use `Promise.all` for independent calls. Check structured results for errors. Use `text(value)`, `image(block)` or `return` to show output. To carry JSON data between scripts in this conversation, use `store(key, value)`, `load(key)` and `store(key, undefined)` to remove a value.

An optional first line such as `// @options: {"timeout_ms": 10000, "max_output_tokens": 2000}` sets bounds for this script within the configured limits.

A failed script can leave completed tool calls in effect. Check what changed before repeating any operation whose outcome is uncertain.

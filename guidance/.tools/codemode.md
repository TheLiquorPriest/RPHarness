---
description: codemode as the model is told it - what the tool runs, what a script reaches, and what comes back. An agent holds it only where its definition lists it and the owner has switched code mode on. A script calls the agent's own tools, and only what it prints enters the agent's context.
doing: running a script
arguments:
  code: The script itself, as plain JavaScript. No JSON around it and no code fence.
---
Runs a script of yours that calls your other tools. Only what the script prints comes back to you; what its calls answer stays inside it. It suits work of many calls whose answers you need in part or in sum.

The input is the script itself: plain JavaScript, run as the body of an async function in QuickJS, so `await` and `return` work at the top level. A script reaches nothing but your tools. There is no Node, no file system, no network, no modules and no timers; a file is read or written with the tool you hold for it.

Calling tools:
- `await tools.<name>({ ...arguments })` calls a tool of yours with the arguments it takes when you call it yourself. `tools` holds every tool you hold but this one and the few that act on your own conversation, which only you call.
- A call passes the same permissions and rules as a call of your own, and one that needs the user's word waits for it.
- A call resolves to the tool's answer as text, or to data where the tool's declaration says so. A call that fails rejects with an Error that carries the tool's own words. A tool that gives data resolves on a failure too where the failure came with data, so check its fields.
- Calls made without `await` run at the same time, and `await Promise.all([...])` waits for several. Calls still under way when the script ends are cancelled.

What comes back:
- `text(value)` adds a piece of output, `console.log(...)` adds a line, and a top-level `return value` adds the value. `image(picture)` shows a picture, given as a base64 data URI or as a picture block. `exit()` ends the script there.
- Where a script gives several pieces of text, each begins with a line `==> text N/M <==`. Console lines come last, together, between `<console_output>` tags.
- A script that fails comes back with what ended it and the calls it had made before that. Those calls are not undone.

An optional first line sets the script's own bounds: `// @options: {"timeout_ms": 60000, "max_output_tokens": 10000}`. `timeout_ms` ends the script once that much time has passed, its calls and its waits included. `max_output_tokens` cuts its output to about that size, keeping the start and the end. Neither passes what the user has set: a line that asks more is held to the user's settings, and without the line they hold alone.

Between scripts, `store(key, value)` keeps a JSON value for the later scripts of this conversation, `load(key)` reads it back, and `store(key, undefined)` removes it. It is for small things such as ids and sums.

Find tools by what you want to do with `return await api({ query: "what you want to do" })`. Add `namespace` to search within one group. Pass tool or group names together to `await api(name, otherName)` to see their declarations. A large group can give an index. Ask for a tool by name to read its full description and the arguments it takes. The group itself cannot be called. Use the tool's declared name in `await tools.<name>(args)`.

`ALL_TOOLS` lists the tools a script can call. `await searchTools(query, { limit })` returns matching tools and `await describeTool(name)` gives a tool's declaration and result type. If a script is interrupted, check what its calls already changed before continuing. A missing answer leaves the change uncertain.
{{#draws}}

Drawing: `(await models.getAvailableOfType("image"))[0]` is the model the user named for pictures, and `await models.generateImages(model, { input: [{ type: "text", text: "what to draw" }] })` draws with it. The result's `output` holds the pictures as blocks. Show each with `image(block)`, or none of it comes back to you. A drawing is counted and paid for as one you ask for yourself.
{{/draws}}
{{#classifies}}

Questions for a classifier: `(await models.getAvailableOfType("classifier"))[0]` is the classifier the user named, and `await models.classify(model, { state: { ... }, questions: { <id>: { type, instructions, criteria } } })` answers each question about `state`. A question's `type` is `"bool"` (its criteria are `{ true: "...", false: "..." }`), `"choice"` (its criteria map each label to its meaning) or `"score"` (its criteria list the levels as strings, lowest first).
{{/classifies}}

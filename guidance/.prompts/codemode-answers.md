---
description: "WORDS: stand-ins, Pi's English, to be replaced. Every word an agent reads of codemode's answers: the head of a script's result and its layout, a failure and what was called before it, a cut and a saved picture, a script that cannot be taken up after a restart, what a script is told when it calls a model, finds a tool or uses a global wrongly (script_ lines are what the script's own code reads, each fill left for the script to fill), what the sandbox says (host_ lines) and what is wrong with a script's options line (source_ lines). A line left out is given empty. {{nl}} is a line break in every line."
format: lines
---
header: {{#ok}}Script completed{{/ok}}{{^ok}}Script failed{{/ok}}{{nl}}Wall time {{seconds}} seconds{{nl}}Output:{{nl}}
text_item: ==> text {{index}}/{{total}} <=={{nl}}{{text}}
console_block: <console_output>{{nl}}{{lines}}{{nl}}</console_output>
script_error: Script error:{{nl}}{{error}}
timed_out: Script timed out: {{message}}
aborted: Script aborted: {{message}}
sandbox_failed: Script sandbox failed: {{message}}
no_calls: No tool calls were made.
calls_before: Tool calls made before the failure (they are not undone): {{calls}}
truncated: Warning: truncated output (original token count: {{tokens}}){{nl}}Total output lines: {{lines}}{{nl}}{{nl}}{{head}}…{{removed}} tokens truncated…{{tail}}
full_output: {{nl}}{{nl}}[Full output: {{path}} (read with offset/limit)]
full_output_unsaved: {{nl}}{{nl}}[Could not save the full output: {{error}}]
image_saved: [Image saved to {{path}} ({{mimeType}}, {{bytes}} bytes)]
image_unsaved: [Image ({{mimeType}}, {{bytes}} bytes) could not be saved: {{error}}]
images_not_shown: Note: models.generateImages() returned {{count}} images that the script did not show. Show each image block of result.output with image(block).
cannot_resume_version: The script cannot resume: it started under code mode version {{was}}, this is {{now}}.
cannot_resume_sandbox: The script cannot resume: the sandbox changed since it started ({{was}} -> {{now}}).
deadline_passed: Script timed out: its deadline passed while it was interrupted.
diverged: The script took a different path when resumed after a restart: {{detail}}
diverged_ended_early: it ended after result {{seq}}, where it went on before.
diverged_was: call {{id}} is {{call}}, but was a call to {{was}}
diverged_not_tool: call {{id}} is {{call}}, but was a tool call
diverged_call: call {{id}} is {{call}}: {{error}}
diverged_first_count: its first run made {{made}} calls, where it had made {{had}}
diverged_count: after result {{seq}} it had made {{made}} calls, where it had made {{had}}
diverged_waits: it waits without making call {{id}}, which it made before
diverged_other: call {{id}} is {{call}}, but was {{was}}
sandbox_closed: The code mode sandbox was closed while the script ran
nested_truncated: {{tool}}: {{message}}
nested_truncated_more: Additional nested calls with truncated output: {{count}}.
tool_failed: Tool {{tool}} failed
unknown_global: Unknown global {{name}}
describe_tool_expects: describeTool() expects a tool name
describe_namespace_expects: describeNamespace() expects a namespace name
search_expects_query: searchTools() expects a query string
search_bad_limit: searchTools() limit must be a positive integer
search_bad_namespace: searchTools() namespace must be a string
tool_sample: {{description}}{{nl}}{{nl}}codemode tool declaration:{{nl}}```ts{{nl}}{{declaration}}{{nl}}```
model_done: {{call}} {{model}} done
model_stopped: {{call}} {{model}} {{reason}}: {{error}}
value: {{#keys}}{ {{keys}} }{{/keys}}{{^keys}}{{kind}}{{/keys}}
unknown_model_type: Unknown model type {{type}}. Use "chat", "image", or "classifier".
provider_not_string: provider must be a string
catalog_expects: models.getModelOfType(type, provider, id) expects three strings, got ({{got}}). The provider and the id are separate arguments.
model_expects: {{call}}() expects a {{type}} model as its first argument, got {{got}}.{{none}} {{hint}}
model_expects_none:  models.getModelOfType() returns undefined for an unknown provider or id.
model_list_hint: List the {{type}} models you can use with models.getAvailableOfType("{{type}}").
model_wrong_type: "{{provider}}/{{id}}" is a {{actual}} model, not a {{type}} model. {{hint}}
model_unknown: Unknown {{type}} model "{{provider}}/{{id}}". {{hint}}
classify_expected: models.classify() {{problem}}. Expected context: { state: { ... }, images?: [...], questions: { <id>: { type, instructions, criteria } } }.
classify_context: expects a context object as its second argument, got {{got}}
classify_state: context.state must be an object, got {{got}}
classify_images: context.images must be an array, got {{got}}
classify_image: context.images[{{index}}] must be an image block, got {{got}}
classify_questions: context.questions must map question IDs to questions, got {{got}}
classify_question: {{at}} must be a question object, got {{got}}
classify_instructions: {{at}}.instructions must be a string
classify_choice: {{at}} is a "choice" question, so criteria must map each label to its meaning
classify_score: {{at}} is a "score" question, so criteria must list the levels as strings, lowest first
classify_bool: {{at}} is a "bool" question, so criteria must be { true: string, false: string }
classify_type: {{at}}.type must be "choice", "score", or "bool", got {{type}}
images_expected: models.generateImages() {{problem}}. Expected context: { input: [{ type: "text", text: <prompt> }, ...optional { type: "image", data: <base64>, mimeType } references] }.
images_context: expects a context object as its second argument, got {{got}}
images_input: context.input must be a non-empty array of blocks, got {{got}}
images_block: context.input[{{index}}] must be a text or image block, got {{got}}
script_member_missing: {{label}}.{{property}} does not exist.
script_member_close: Did you mean {{names}}?
script_member_available: Available: {{names}}.
script_member_check: Check for a member with "{{property}}" in {{label}}.
script_tools_hint: ALL_TOOLS lists every tool; searchTools(query) finds tools by topic.
script_store_key: {{name}}() key must be a string
script_store_not_json: store({{key}}) value is not JSON-serializable
script_store_not_json_error: store({{key}}) value is not JSON-serializable: {{error}}
script_store_value_too_large: store({{key}}) value has {{chars}} characters of JSON, more than the limit of {{most}}. {{hint}}
script_store_full: store is full: stored values would exceed {{most}} characters of JSON. Delete keys with store(key, undefined). {{hint}}
script_store_hint: store() is for small state such as IDs or summaries. Show images with image(), keep large data in variables, or write it to a file with a tool.
script_output_limit: script output exceeded the limit of {{chars}} characters or {{items}} text(), image(), and console calls. Print a summary instead, or write large data to a file with a tool.
script_image_expects: image expects a non-empty image URL string, an object with image_url, or an image block { type: "image", data, mimeType }
script_image_not_block: image only accepts image blocks, got "{{type}}"
script_image_no_data: image expected image block data
script_image_remote: remote image URLs are not supported in tool outputs. Pass a base64 data URI instead
script_image_not_data_uri: invalid image output. Pass a base64 data URI instead
script_image_bad_base64: invalid image output. The image data is not valid base64 (truncated or corrupted?)
script_image_unknown_type: invalid image output. The image data is not a PNG, JPEG, GIF, or WebP image
script_waits_on_nothing: The script is waiting on a promise that can never settle: no tool call is pending, and timers do not exist here.
script_undescribable_throw: The script threw a value that cannot be described
host_timed_out: Execution timed out after {{ms}} ms
host_aborted: Execution aborted
host_closed: Sandbox closed
host_bridge_broken: Sandbox bridge broken. The script may have modified built-ins such as a prototype's toJSON.
host_failed: Sandbox host failed: {{error}}
host_worker_exited: Worker exited with code {{code}} before the script settled
host_quickjs_failed: Failed to load QuickJS: {{error}}
host_worker_failed: Failed to start worker: {{error}}
host_budget_exceeded: Execution exceeded its interrupt budget of {{budget}}
source_empty: Expected JavaScript source text (non-empty). Provide JS only, optionally with a first line `// @options: {"max_output_tokens": 1000}`.
source_misplaced: The // @options: line must be the first line of the input; found one on line {{line}}
source_without_code: The @options line must be followed by JavaScript source on subsequent lines
source_not_object: @options must be a JSON object with supported fields `max_output_tokens` and `timeout_ms`
source_bad_json: @options must be valid JSON with supported fields `max_output_tokens` and `timeout_ms`: {{error}}
source_unknown_field: @options only supports `max_output_tokens` and `timeout_ms`; got `{{field}}`
source_bad_tokens: @options field `max_output_tokens` must be a non-negative safe integer
source_bad_timeout: @options field `timeout_ms` must be a positive integer up to {{most}}

---
description: Every word an agent reads of codemode's answers - the head of a script's result and its layout, a failure and the calls made before it, a cut, a kept picture, a script that cannot go on after a restart, what a script is told when it calls a model, looks for a tool or uses a global wrongly (script_ lines are read by the script's own code, each fill left for the script to fill), what a tool or namespace lookup returns (api_ lines), what the sandbox says (host_ lines) and what is wrong with a script's options line (source_ lines). A line left out is given empty. {{nl}} is a line break in every line.
format: lines
---
header: {{#ok}}The script finished{{/ok}}{{^ok}}The script failed{{/ok}} after {{seconds}} seconds.{{nl}}Output:{{nl}}
text_item: ==> text {{index}}/{{total}} <=={{nl}}{{text}}
console_block: <console_output>{{nl}}{{lines}}{{nl}}</console_output>
script_error: What ended it:{{nl}}{{error}}
timed_out: The script did not finish in time. {{message}}
aborted: The script was stopped before it finished. {{message}}
sandbox_failed: The script could not be run to its end. {{message}}
no_calls: It had called no tool.
calls_before: Calls it had made before it failed, which are not undone: {{calls}}
truncated: The output was cut to fit. It was about {{tokens}} tokens in {{lines}} lines, and its middle is left out.{{nl}}{{nl}}{{head}}…{{removed}} tokens left out…{{tail}}
full_output: {{nl}}{{nl}}[The whole output is at {{path}}. Read it in parts.]
full_output_unsaved: {{nl}}{{nl}}[The whole output was not kept. A larger max_output_tokens in the script's first line gives more of it.]
image_saved: [Picture kept at {{path}} ({{mimeType}}, {{bytes}} bytes)]
images_not_shown: Pictures drawn and not shown by the script: {{count}}. Show each picture block of a drawing's output with image(block), or it does not come back to you.
cannot_resume_version: The script was cut by a restart and cannot go on, because code mode has changed since it began ({{was}}, now {{now}}). Check the results of earlier calls before continuing. Their changes stand. If a call lost its answer, verify whether its change took effect. Leave any uncertain change pending and report it.
cannot_resume_sandbox: The script was cut by a restart and cannot go on, because its sandbox has changed since it began ({{was}}, now {{now}}). Check the results of earlier calls before continuing. Their changes stand. If a call lost its answer, verify whether its change took effect. Leave any uncertain change pending and report it.
deadline_passed: The script was cut by a restart, and its time limit passed before it could go on.
diverged: The script was cut by a restart and took another path when it went on: {{detail}} A script has to do the same thing each time it is run over the same answers.
diverged_ended_early: it ended after result {{seq}}, where before it had gone on.
diverged_was: its call {{id}} is now {{call}}, and before was a call of {{was}}.
diverged_not_tool: its call {{id}} is now {{call}}, and before was a call of a tool.
diverged_call: its call {{id}}, {{call}}, failed: {{error}}
diverged_first_count: at its start it made {{made}} calls, where before it had made {{had}}.
diverged_count: after result {{seq}} it had made {{made}} calls, where before it had made {{had}}.
diverged_waits: it waits without making call {{id}}, which it had made before.
diverged_other: its call {{id}} is now {{call}}, and before was {{was}}.
sandbox_closed: The application closed while the script ran.
nested_truncated: {{tool}}: {{message}}
nested_truncated_more: Other calls whose answers were cut: {{count}}.
tool_failed: {{tool}} failed and gave no reason.
unknown_global: There is no global named {{name}}.
api_expects: // Give api() a tool name, a namespace name or an object with a query. A query can also name a namespace and a limit.
api_search_instead: // No tool or namespace is named "{{name}}". Here is the search for those words.
api_no_namespace: // There is no namespace named "{{name}}" among your tools.
api_no_matches: // No tool{{#namespace}} in {{namespace}}{{/namespace}} matched "{{query}}".
api_matches: // The closest matches for "{{query}}"{{#namespace}} in {{namespace}}{{/namespace}} follow.
api_namespace_index: // {{name}} contains {{count}} tools.{{#prefix}} Each name below follows tools.{{prefix}} in a call.{{/prefix}} To see declarations use await api({{examples}}). To search within this group use await api({ query: "what you want to do", namespace: "{{name}}" }).
api_signatures: // For a tool's full declaration, pass its name to await api(name).
api_instructions: // Read the full instructions with await describeNamespace("{{name}}").
describe_tool_expects: describeTool() takes a tool's name.
describe_namespace_expects: describeNamespace() takes a namespace's name.
search_expects_query: searchTools() takes what to look for, as a string.
search_bad_limit: searchTools() takes a limit that is a whole number above 0.
search_bad_namespace: searchTools() takes a namespace that is a string.
tool_sample: {{description}}{{nl}}{{nl}}Its declaration in a script:{{nl}}```ts{{nl}}{{declaration}}{{nl}}```
model_done: {{call}} on {{model}} finished.
model_stopped: {{call}} on {{model}} ended early ({{reason}}): {{error}}
value: {{#keys}}{ {{keys}} }{{/keys}}{{^keys}}{{kind}}{{/keys}}
unknown_model_type: There is no model type {{type}}. A script's models are of type "image" or "classifier".
provider_not_string: The provider must be a string.
catalog_expects: models.getModelOfType(type, provider, id) takes three strings and was given ({{got}}). The provider and the id are two arguments.
model_expects: {{call}}() takes a {{type}} model as its first argument and was given {{got}}.{{none}} {{hint}}
model_expects_none:  models.getModelOfType() gives undefined for a provider or an id it does not know.
model_list_hint: models.getAvailableOfType("{{type}}") lists the {{type}} models a script may use.
model_wrong_type: "{{provider}}/{{id}}" is a {{actual}} model, not a {{type}} model. {{hint}}
model_unknown: There is no {{type}} model "{{provider}}/{{id}}" for a script to use. {{hint}}
classify_expected: models.classify() {{problem}}. It takes a context of this shape: { state: { ... }, images?: [...], questions: { <id>: { type, instructions, criteria } } }.
classify_context: takes a context object as its second argument and was given {{got}}
classify_state: takes an object as context.state and was given {{got}}
classify_images: takes an array as context.images and was given {{got}}
classify_image: takes a picture block as context.images[{{index}}] and was given {{got}}
classify_questions: takes context.questions as a map from question ids to questions and was given {{got}}
classify_question: takes a question object at {{at}} and was given {{got}}
classify_instructions: takes a string at {{at}}.instructions
classify_choice: has a "choice" question at {{at}}, whose criteria must map each label to its meaning
classify_score: has a "score" question at {{at}}, whose criteria must list the levels as strings, lowest first
classify_bool: has a "bool" question at {{at}}, whose criteria must be { true: string, false: string }
classify_type: takes "choice", "score" or "bool" at {{at}}.type and was given {{type}}
images_expected: models.generateImages() {{problem}}. It takes a context of this shape: { input: [{ type: "text", text: <what to draw> }, ...optional { type: "image", data: <base64>, mimeType } to draw from] }.
images_context: takes a context object as its second argument and was given {{got}}
images_input: takes context.input as an array of at least one block and was given {{got}}
images_block: takes a text or picture block at context.input[{{index}}] and was given {{got}}
draw_not_given: A script of yours cannot draw. You do not hold the right to draw, or the user has named no connection for pictures.
classifier_not_named: A script of yours has no classifier to ask. The user has named none.
script_member_missing: {{label}}.{{property}} does not exist.
script_member_close: Did you mean {{names}}?
script_member_available: There are: {{names}}.
script_member_check: Look in {{label}} for a member with "{{property}}" in its name.
script_tools_hint: Look up the name "{{name}}" with await api("{{name}}"). ALL_TOOLS lists the tools your script can call.
script_namespace_called: {{label}} names a group of tools. Look up the group with api() and call a tool in it by the name in its declaration.
script_store_key: {{name}}() takes a key that is a string.
script_store_not_json: The value given to store({{key}}) cannot be written as JSON.
script_store_not_json_error: The value given to store({{key}}) cannot be written as JSON: {{error}}
script_store_value_too_large: The value given to store({{key}}) is {{chars}} characters of JSON, and one value may be {{most}}. {{hint}}
script_store_full: The store is full: with this value it would pass {{most}} characters of JSON. store(key, undefined) removes a key. {{hint}}
script_store_hint: store() is for small things such as ids and sums. Show a picture with image(), keep large data in a variable, or write it to a file with a tool of yours.
script_output_limit: The script printed more than {{chars}} characters, or made more than {{items}} calls of text(), image() and console. Print what you need of the data, or write the whole to a file with a tool of yours.
script_value_too_deep: A value nested deeper than {{most}} levels cannot be handed to a tool, kept or printed. Flatten it.
script_image_expects: image() takes a picture as a base64 data URI, as an object with image_url, or as a picture block { type: "image", data, mimeType }.
script_image_not_block: image() takes a picture block and was given a block of type "{{type}}".
script_image_no_data: The picture block given to image() has no data.
script_image_remote: image() cannot show a picture from a web address. Give it as a base64 data URI.
script_image_not_data_uri: image() was given something that is no picture. Give it as a base64 data URI.
script_image_bad_base64: The picture given to image() is not valid base64. It may have been cut short.
script_image_unknown_type: The picture given to image() is not a PNG, a JPEG, a GIF or a WebP.
script_waits_on_nothing: The script waits on a promise that can never settle: no call of a tool is under way, and there are no timers here.
script_undescribable_throw: The script threw a value that cannot be shown.
host_timed_out: It was ended after {{ms}} ms.
host_aborted: Nothing more of it ran.
host_closed: The application was closing.
host_bridge_broken: Its link to your tools broke. The script may have changed a built-in, such as a prototype's toJSON.
host_failed: Its sandbox failed: {{error}}
host_worker_exited: Its worker ended with code {{code}} before the script was done.
host_quickjs_failed: The JavaScript engine could not be loaded: {{error}}
host_worker_failed: Its worker could not be started: {{error}}
host_budget_exceeded: It used up its budget of {{budget}} steps.
source_empty: The input was empty. Give the script itself as plain JavaScript, with an optional first line such as // @options: {"max_output_tokens": 1000}.
source_misplaced: The // @options: line must be the first line, and it stands on line {{line}}.
source_without_code: The // @options: line must be followed by the script on the lines after it.
source_not_object: The options must be a JSON object. They take max_output_tokens and timeout_ms.
source_bad_json: The options are not valid JSON: {{error}}. They take max_output_tokens and timeout_ms.
source_unknown_field: The options take max_output_tokens and timeout_ms, and were given {{field}}.
source_bad_tokens: max_output_tokens must be a whole number, 0 or above.
source_bad_timeout: timeout_ms must be a whole number above 0 and at most {{most}}.

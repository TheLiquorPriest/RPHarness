---
description: Results, input errors, limits and restart notices for QuickJS scripts.
format: lines
---
header: {{#ok}}The script finished{{/ok}}{{^ok}}The script failed{{/ok}} after {{seconds}} seconds.{{nl}}
script_error: The script stopped with this error.{{nl}}{{error}}
timed_out: The script did not finish in time.
aborted: The script was stopped before it finished.
sandbox_failed: The sandbox could not finish the script.{{#message}} {{message}}{{/message}}
no_calls: The script made no tool calls.
calls_before: The script called {{calls}} before it stopped. Check their effects before repeating them.
truncated: The output exceeded the limit. The original contained about {{tokens}} tokens in {{lines}} lines. The end is omitted.
cannot_resume_version: The script cannot resume because the runtime version changed from {{was}} to {{now}}. Check the results of earlier calls before continuing. Leave any uncertain change pending.
cannot_resume_sandbox: The script cannot resume because the sandbox changed from {{was}} to {{now}}. Check what took effect and reuse any confirmed results.
deadline_passed: The script's time limit expired before it could resume.
diverged: The script took another path when it resumed. {{detail}} Check completed actions before starting a new script.
diverged_ended_early: It ended after result {{seq}} while the earlier run continued.
diverged_first_count: It started with {{made}} calls instead of {{had}}.
diverged_count: After result {{seq}}, it made {{made}} calls instead of {{had}}.
diverged_waits: The script is waiting without issuing the previous call {{id}}.
diverged_other: Call {{id}} changed from {{was}} to {{call}}.
tool_failed: {{tool}} failed without providing a reason.
search_expects_query: searchTools() needs a search string.
search_bad_limit: The search limit must be a positive integer.
search_bad_namespace: The search namespace must be a string.
script_store_value_too_large: The JSON value for {{key}} uses {{chars}} characters. At most, one value may be {{most}} characters long. {{hint}}
script_store_full: The change would exceed the store limit of {{most}} characters. Use store(key, undefined) to remove a key. {{hint}}
script_store_hint: Keep identifiers and other small JSON values in the store. Use local variables for temporary data.
script_value_too_deep: The value exceeds {{most}} levels of nesting. Flatten it before passing it to a tool, storing it or printing it.
source_empty: Provide JavaScript in the code field.
source_misplaced: Put // @options: on the first line. It appears on line {{line}}.
source_without_code: Add the script after the // @options: line.
source_not_object: The options must be a JSON object with max_output_tokens or timeout_ms.
source_bad_json: The script options must be valid JSON.
source_unknown_field: The options include an unknown field. Use only max_output_tokens and timeout_ms.
source_bad_tokens: max_output_tokens must be an integer of zero or more.
source_bad_timeout: timeout_ms must be a positive integer no greater than {{most}}.

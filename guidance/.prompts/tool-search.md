---
description: The words tool_search and tool_use answer with - each tool a search found, with what it takes (untyped is the word for a value of any kind), the guide to the family of a tool a search found when the agent's opening does not hold it (given once in a session, then named), a guide asked for by name (a tool's guide file .tools/<tool>.guide.md whole; for a tool with none, its description and each argument it takes; a family's guide), and a name that has no guide, what a search did not find, a tool that waits to be switched on, and a name that is no tool. A found tool's family is the name of its group, which an agent definition's out_of_reach takes; the families of RPH's own tools are files, todo, reply, agents, jobs, chat, lore, continuity, prompt, skills, suggestions, stores, web, workflow and tools. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words; on some connections the model is then shown its provider's own note that the tool gave nothing, such as "(no tool output)".
format: lines
---
found: {{name}} ({{family}}): {{line}} Takes {{takes}}
untyped: any
more: {{count}} more found. Give more words, or a higher limit, to see them.
guide: How to use the {{family}} tools: {{guide}}
guide_given: The guide to the {{family}} tools was given earlier in this session.
guide_whole: The whole guide to {{name}}: {{guide}}
guide_argument: - {{name}}{{#optional}} (optional){{/optional}}, {{takes}}{{#words}}: {{words}}{{/words}}
guide_none: There is no guide to {{name}}: it is no tool or family of tools that you can use.
waiting: {{name}} waits for the player to switch it on, so {{tools}} cannot be used yet.
loaded: {{#names}}Loaded for you: {{names}}. From your next call, call a loaded tool by its own name, as one of your own.{{/names}}{{#again}}{{#names}} {{/names}}Loaded earlier and still yours: {{again}}.{{/again}}
none_found: No tool was found for {{words}}.
no_words: Give the words to look for.
no_tool: There is no tool named {{tool}} that you can use.
not_switched_on: {{tool}} was not run: {{name}} waits for the player to switch it on.

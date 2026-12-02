---
description: How the workflows in force are laid out for an agent whose fixed list holds the tool workflow, after the skills in its opening block. A workflow is a file of a turn's instructions in phases (workflows/<name>.md); only those whose header says when they fit (when) are listed here. Each in the list (workflows) gives its name, its when line, and, where it has phases, phases (their names, in order, joined by commas) and steps (each phase with its name, its line, and the skills it gives whole as skills). A lead's session holds the list as its session opened it, and its briefing says when the list no longer stands (the notices part's workflows_changed line). Take the list out and the agent is told of no workflow, though it can still load one by name.
---
## Workflows

A workflow is a turn's instructions, in phases. These are in force, each with when it fits and its phases in order. `workflow` with a name gives that workflow's instructions.

{{#workflows}}
- {{name}}: {{when}}{{#phases}} Phases: {{phases}}.{{/phases}}
{{/workflows}}

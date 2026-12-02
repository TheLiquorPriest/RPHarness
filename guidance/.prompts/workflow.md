---
description: The words the tool workflow answers with. One line per name, a name, a colon, then its text. loaded opens the answer to a workflow named for the first time in a run, before its instructions (its body) and one phase_listed line for each of its phases (phase, line, and skills where the phase gives any). already answers a name whose instructions are before the agent already (loaded earlier in the run, or handed whole in its briefing for a situation of the turn, which handed says). phase answers a phase entered (name, phase, line; skills, the skills it gives whole, which follow it laid out by the skills part; before, the skills it names that are before the agent already). nothing_named answers a call that names neither, none_chosen a phase named before any workflow was chosen in the run, no_phase a phase the workflow does not list (phases, its phases), not_found a name no workflow in force has (names, the workflows in force). Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
loaded: You chose the workflow {{name}}. Its instructions follow.{{#phases}} Its phases, in order, are listed after them; call workflow with phase as you enter each.{{/phases}}
phase_listed: - {{phase}}: {{line}}{{#skills}} (it gives you the skills {{skills}} whole){{/skills}}
already: You chose the workflow {{name}}. Its instructions are already before you{{#handed}}, in this turn's briefing{{/handed}}.{{#phases}} Its phases: {{phases}}.{{/phases}}
phase: You are in the phase {{phase}} of the workflow {{name}}: {{line}}{{#skills}} It gives you the skills {{skills}} whole; they follow.{{/skills}}{{#before}} The skills {{before}} are already before you.{{/before}}
nothing_named: workflow did nothing: it was given neither a workflow's name nor a phase.{{#names}} The workflows in force: {{names}}.{{/names}}
none_chosen: workflow did nothing: no workflow has been chosen in this run, so it has no phases to enter. Name one with name.{{#names}} The workflows in force: {{names}}.{{/names}}
no_phase: workflow did nothing: the workflow {{name}} has no phase {{phase}}.{{#phases}} Its phases: {{phases}}.{{/phases}}{{^phases}} It names no phases.{{/phases}}
not_found: workflow did nothing: there is no workflow {{name}} in force.{{#names}} The workflows in force: {{names}}.{{/names}}{{^names}} No workflow is in force.{{/names}}

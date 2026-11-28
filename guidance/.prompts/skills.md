---
description: How the skills in force are laid out for an agent, at the end of the lead's opening block and of a sub-agent's instructions. The list (listed) gives each skill listed for an agent that holds skill_load by its name and the description its SKILL.md header gives; a skill switched off, or one the agent's definition or the setting agents.<definition>.skills makes off, always or when, is not listed. The loaded block gives the whole text of each skill that is always before the agent, after the list and whether it holds skill_load or not, and of each skill a rule puts before it. One replaced at a nearer level is given as that level's file has it. Given only while there is something to give. Take the file out and nothing is given. It lays the skills out; it asks for nothing.
---
{{#listed}}
## Skills

These skills are in force. skill_load gives a skill's whole text by its name.

{{/listed}}
{{#skills}}
- {{name}}: {{description}}
{{/skills}}
{{#loaded}}

## The skill {{name}}

{{body}}
{{/loaded}}

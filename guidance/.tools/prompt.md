---
description: prompt as the model is told it - what the tool does, and what its argument is. What it leaves out is its guide, prompt.guide.md.
doing: reading the chat application's prompt
arguments:
  names: The parts to read, each by name. Leave it out for the map.
---
Reads the prompt the chat application assembled for this reply, part by part. With no names it gives the map of its parts. With names it gives each part's text exactly as it stands in the prompt, by the name the map gives it. Every name it takes (history[-30:], lore[e-112], kind(style) and the rest) is in its guide: tool_search with guide prompt.

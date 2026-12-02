---
description: prompt's guide as the model is given it when it asks tool_search for it - everything prompt's description leaves out, the names of parts one by one, with worked calls. Delete this file and the guide given is prompt's description with its argument's words.
---
prompt reads the prompt the chat application assembled for this reply, part by part.

**names** - The parts to read, each by name. Leave it out for the map of the prompt.

**The map.** With no names it gives the map: each part's name, its kind, how it behaves, its size and a line on what it is, then any notice about the prompt's shape.

**A part by name.** With names it gives each part's text exactly as it stands in the prompt. A part goes by the name the map gives it.

**Chat history** goes by message:
- history[-30:] for the last thirty messages in the prompt;
- history[#120..#130] for the chat's messages 120 to 130 that are in it;
- history for all of it.
History the prompt left out is read with chat_read.

**A lore entry** in the prompt goes by its id, lore[e-112].

**A kind.** kind(style) gives every part of that kind; the kinds are instructions, style, character, persona, world, note, lore, history and other.

**The rest.** message[3] is the fourth message whole, layout is the raw layout the prompt was cut by, and * is the whole prompt.

    prompt {}
    prompt {"names": ["persona", "history[-30:]"]}
    prompt {"names": ["kind(style)", "lore[e-112]", "message[3]"]}

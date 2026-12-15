---
description: lore_read's guide as the model is given it when it asks tool_search for it - everything lore_read's description leaves out, argument by argument, with worked calls. Delete this file and the guide given is lore_read's description with its arguments' words.
---
lore_read reads lore entries, each with its title, its source, the words that activate it and who may know it: in full, or as much of each as you ask for. Its secrets are shown as secrets, with their ids and who holds them. What is not the whole entry ends with a line that says how much it is of how much.

**ids** - The ids of the entries to read, such as e-112 or w-31.

When people in a group know different parts of one entry, its id can appear more than once. Each reading names the people who can use it. Keep those readings separate, even when a reader answers a question about them.

**how** - How much of each entry:
- whole: its text in full, which is what it gives when you leave this out;
- part: some of its lines;
- gist: the short line the lore's index keeps for it.

**start** - With how part, the first line to give, counted from 1. Leave it out to start at the first.

**end** - With how part, the last line to give. Leave it out for as many lines as one part holds.

**question** - A question about these entries. A reader reads them in full and answers it, and its answer is what you are given in place of the entries; how, start and end are then left aside. Asked with a question, it gives the answer of a reader that read the entries in full, and not the entries.

    lore_read {"ids": ["e-112", "w-31"]}
    lore_read {"ids": ["e-112"], "how": "part", "start": 20, "end": 40}
    lore_read {"ids": ["e-112", "e-113", "e-140"], "how": "gist"}
    lore_read {"ids": ["e-112", "e-113"], "question": "Who held the lighthouse before the storm?"}

---
description: delegate's guide as the model is given it when it asks tool_search for it - everything delegate's description leaves out, argument by argument, with worked calls. Delete this file and the guide given is delegate's description with its arguments' words.
---
delegate starts another agent on a task, as its definition says: its own model, its own tools, its own instructions. Several delegate calls in one message run at the same time. Each of its arguments in full:

**agent** - The name of the agent definition to start.

**brief** - Its task, in full. It sees nothing of your conversation, only this and what you give it.

**attach** - What to give it beside the task, each by name:
- file:<path> for a file (from the chat's folder, or from this turn's folder);
- chat:history[scene], chat:history[-30:] or chat:history[#120..#179] for a stretch of the chat;
- lore:<id> for a lore entry;
- prompt:<name> for a part of the prompt by the name the prompt tool gives it (prompt:persona, prompt:kind(style), prompt:history[-10:]);
- a thing of your own window by the name the window tool gives it (call:<id>, work:<id>..<id>, briefing:<section>, given:<name>, carry), even where you let it go;
- or the name of a view of the story the system offers.

A short text goes whole. A long one can go as a line and an outline, with the whole kept for the agent. Where it can bring the text back with `window` or read it with `file_read`, the line tells it how. If the work turns on the words of a passage, name the passage in the brief and ask the agent to read it. An outline shows where to look, not what the passage says.

**plays** - The character it plays, when it plays one.

**returns** - What to send back, when you want it in a particular form.

**keep** - true to keep the agent after this turn's reply goes out, so agent_message can still reach it; without it the agent ends when the reply goes out.

**for** - The purpose you start it for, when its definition names purposes - it is given what its definition names for that purpose, in place of what it names for every start.

**leave** - Names of what its definition gives it that it is not to be given this time, each as its definition writes it.

**preview** - true to start nobody and see what it would be given, each name with its size in tokens and who named it.

**The answer.** What the agent last says comes back, with the name it goes by this turn (such as gm-1), which agent_message and agent_drop take as `agent`. A long answer comes back as a receipt: the answer cut short, and the lines of the file that hold it whole, to read where you need more than the receipt gives.

    delegate {"agent": "gm", "brief": "Rule whether Wren can swim the channel at night.", "attach": ["chat:history[-30:]", "lore:e-12", "file:notes/tides.md"], "returns": "Yes or no, then one line on why."}
    delegate {"agent": "gm", "brief": "Rule on the jump.", "for": "check", "leave": ["chat:history[scene]"], "preview": true}
    delegate {"agent": "historian", "brief": "Keep the record of this scene as it goes.", "attach": ["call:c-14"], "keep": true}

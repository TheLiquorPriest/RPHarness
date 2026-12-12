---
description: window's guide as the model is given it when it asks tool_search for it - everything window's description leaves out of shared windows, with worked calls. Delete this file and the guide given is window's description with its arguments' words.
---
A shared window is a text that several agents hold in their own windows, each seeing what the others write in it. Each has a life (this turn, the scene, or the chat), an owner who made it, writers who write and mend its parts (window_write), readers who read it, its parts, each with every version kept, and a conversation that every member may speak into. Opened, a window stands in yours as one thing, window:<name>, with a thing for each part, window:<name>/<part>, and one for what has been said in it, window:<name>#said: you let go of them and bring them back as any other. Shared windows and their parts live in memory, not on disk: `window` and `window_write` open and write them, and `file_find` and `file_read` do not reach them (a slash in `window:sandbox/r01` names the part `r01` of `sandbox`, whereas a slash in a window's own name such as `gm/table` names a window inside a namespace). While it is open, what others write, say or change in it reaches you after your work at your next call. Words said into a window are a line of its conversation, before every member of it. They wake the members the speaker names (say, with hear: a member by name, by session, or owner); with none named they wake the owner and every writer; an empty list wakes nobody. A reader sees them there and is never woken by them. The owner locks the window or a part of it, and adds and removes members. The turn's reply draft is the window reply: its parts are the reply's.

**make** - A shared window to make, of which you are the owner - name, its name (words joined by / for a window inside another, as gm/table inside gm); life, how long it lasts - turn, scene or chat; members, those beside you, each who (@<key> for a session, a definition's name for its every agent, * for every agent of the chat) and as - writer or reader; parts, its first parts, each a name and its text.

**lock** - As its owner, to lock a shared window whole (name), or one part of it (name and part). After that only you write what is locked, each write with a reason.

**members** - As its owner, to change who is in a shared window - name; add, members each who and as (writer or reader); remove, members by who. You stay its owner.

    window {"make": {"name": "table", "life": "scene", "members": [{"who": "@gm", "as": "writer"}, {"who": "*", "as": "reader"}], "parts": [{"name": "state", "text": "The harbor at dusk; the supply boat is late."}]}}
    window {"open": ["table"]}
    window {"lock": {"name": "table", "part": "state"}}
    window {"members": {"name": "table", "add": [{"who": "@character:Mara", "as": "writer"}], "remove": ["@gm"]}}

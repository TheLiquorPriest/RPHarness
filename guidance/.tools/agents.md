---
description: How the tools that start other agents and talk to them are called - delegate, task, ask_author, agent_message, agent_drop, say and listen. It says how to call them, not when. Delete this file and an agent that holds one of them is given no such guide.
---
delegate takes the definition's name as `agent`, the whole task as `brief` (the agent sees only the brief and what you `attach`, a list of names such as `file:<path>`, `chat:history[-30:]` or `lore:<id>`). Several delegate calls in one message run at the same time. What comes back is what the agent last said, with the name it goes by this turn (such as gm-1), which agent_message and agent_drop take as `agent`.

    delegate {"agent": "gm", "brief": "Rule whether Wren can swim the channel at night.", "attach": ["chat:history[-30:]", "lore:e-12"]}

A definition gives an agent what it names for every start, and may name what it gives for each purpose: `for` names the purpose, and `leave` the names of its list not to give this time. With `preview: true`, nobody starts: the answer lists what it would be given, each name with its size and who named it.

    delegate {"agent": "gm", "brief": "Rule on the jump.", "for": "check", "leave": ["chat:history[scene]"], "preview": true}

task starts several pieces at once and answers once all have ended. Each piece is an instance of a definition, your own unless `agent` names another (for every piece, or in one piece for that piece), with its own `brief`, and `attach`, `for` and `leave` as delegate takes them; `attach` also takes the names of your own window, such as `call:<id>`. `shared` is told to every piece once; `together: true` gives the pieces one notes file. A piece with `fork: true` starts from your own work as it stands. Each receipt names the lines of the file that hold the piece's whole answer.

    task {"shared": "The storm reaches Gannet Rock tonight.", "pieces": [{"brief": "Rule whether the supply boat can land.", "name": "boat"}, {"brief": "Say what Wren knows of the storm.", "fork": true, "name": "wren"}]}

Work over a list goes in batches, one piece each: `shared` holds what every batch is told, each piece's `brief` names its own batch, and `together: true` gives them one running note to read and add to. Each piece starts with its own batch and nothing of the others', so what one batch read does not ride on the next.

    task {"shared": "For each entry, write its subject, its places and its people.", "together": true, "pieces": [{"brief": "Entries 1 to 40.", "name": "batch 1"}, {"brief": "Entries 41 to 80.", "name": "batch 2"}, {"brief": "Entries 81 to 120.", "name": "batch 3"}]}

agent_message goes on with an agent that stopped; if it asked a question, the message is the answer. agent_drop takes back everything the named agent wrote this turn. ask_author puts a `question`, in full, to whoever is in charge of your work; in `searched` you may say what you already know of it, so that you are not told it twice. The answer comes back to the same call.

With `wait: false`, delegate and task start their agents and answer at once with each one's name: you go on, and each answer comes back as words said to you. listen with `until` waits for the ones you name.

    task {"wait": false, "pieces": [{"brief": "Build the room for the first table.", "name": "room 1"}, {"brief": "Build the room for the second table.", "name": "room 2"}]}
    listen {"until": ["room 1", "room 2"]}

Some definitions stand: each agent of theirs is a session of the chat that goes on from its own work, one for each character it plays (such as @character:Mara, by the character's name or id) or one alone (such as @gm). delegate, a task piece and agent_message to a definition that stands reach that one continuing session each time: your brief is said to it, it remembers the last time, and its answer comes back as from any agent, under its address (@gm, or @character: and the character's id), which agent_message and agent_drop take as `agent`, as they take @character:Mara. `keep` changes nothing there. A session's own pieces of its own definition stay agents of their own.

say speaks to a session, or into a shared window by its name; `wait: true` waits for the answer, and without it the answer comes back as words said to you. Into a window, `hear` names the members your line wakes, each by name, by session, or `owner`; an empty list wakes nobody, and left out it wakes the owner and every writer. `wake: false` leaves words to be read when the session next works; words someone waits on reach a session at work at its next request, and `urgent: true` puts other words there too. listen gives what was said to you; `until` waits for the sessions and helpers it names to finish.

    say {"to": "@character:Mara", "text": "The bell rings twice: someone is at the gate.", "wait": true}
    say {"to": "play/gate", "text": "The bell rings twice. Mara, you are nearest the gate.", "hear": ["@character:Mara"], "wait": true}
    listen {"from": ["@gm"]}

Use `@player` to put a question directly to the player when your speaking rights allow it. Ask the question in `text` and give any material the player needs in `attach`. With `wait: true`, the answer comes back to this call. Go on lets you proceed without words from the player. A question that closes unanswered gives you no decision. Without `wait`, the message goes on display and you continue.

    say {"to": "@player", "text": "Where would you like the next scene to begin?", "wait": true}

In a session's piece of work, ask_author puts the question to the owner of the window it was woken in, or to whoever woke it, and waits for the answer. Whom an agent may speak to and start is open unless its own files close it; where the player has closed it, the answer says so and names the file. An agent started for one task may speak to a session and be answered. Words said into a window are before every member of it; a reader sees them there and is not woken. `attach` also takes `window:<name>` and `window:<name>/<part>`, given as the one you speak to may read that window.

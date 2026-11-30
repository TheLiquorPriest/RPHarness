---
description: How the tools that have a reply written by another agent and sent are called - write_reply, reply_edit and reply_release. It says how to call them, not when. Delete this file and an agent that holds one of them is given no such guide.
---
write_reply hands the telling to the agent your definition names as its writer. The `brief` and what you `attach` are all the writer has of the turn beside the prompt. Name a `part` to have the reply written a part at a time: each part is kept in the turn's reply draft, in the order you first asked for it, and asking for a part by a name it already has writes it again. With `live` true the whole reply goes to the player as it is written.

reply_edit changes a part in place, a passage (`old` and `new`) or the whole (`text`), and answers with the change, not with the part. reply_release sends the draft's parts as one reply, or, with `path`, the text of a file. One reply goes out per turn. A part is handed to another agent by its name, reply:<part>, and the whole draft as reply:*.

    write_reply {"part": "arrival", "brief": "Wren reaches the quay at dusk and finds the boat gone. Stop as she turns back.", "attach": ["call:t-4"]}
    reply_edit {"part": "arrival", "old": "the empty quay", "new": "the bare quay"}
    reply_release {}

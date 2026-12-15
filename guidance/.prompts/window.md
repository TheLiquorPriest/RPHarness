---
description: The words of the window tool's answers - the list of what an agent's window holds, what becomes of each thing it lets go of or brings back (whole, or with what inside it stays let go), its handoff, what the change spares and costs, and why a change cannot be made - and the line that stands in the place of a thing let go, with or without the agent's own note. A lore entry's line also gives the line the host's index of the lore keeps for it, where it keeps one, and the lore_read call that reads it whole. In the list, the newest answer that holds a part of the reply's draft whole goes by the name reply:<part>, and says how many changes reply_edit has made to that part since (edits); an older one goes by its own name and says it is an earlier whole text of the part (earlier). One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words; delete line or note_line and a thing let go leaves nothing in its place. at_hand is the line of a thing a definition gives at hand (an item written at-hand:<name>). It starts as this line rather than whole; the line says what it is, its size and the call that brings it whole after the agent's work, and changed marks one whose text changed since the agent last held it. replaced is the line left where a thing a standing session's stretch was handed stood, once a later stretch handed it again because its text had changed. The lines also answer what the tool does with shared windows - one made, its members changed, it or a part of it locked, one opened into the agent's window or closed - and window_write's writing of a part (written, mended, or amended by the owner with a reason); and say why such a change cannot be made - no such window, one there already, the agent no member or no writer or not the owner, a part locked and by whom, the owner who stays, no such part, a passage not found or found more than once, an amendment with no reason. In the list, a shared window opened is a thing, with a thing for each of its parts and one for what has been said in it.
format: lines
---
line: [Let go: {{name}}, {{tokens}} tokens{{#title}}, {{title}}{{/title}}{{#tool}}, the result of {{tool}}{{/tool}}. window {"bring_back": ["{{name}}"]} brings it back whole{{#lore}}, and lore_read {"ids": ["{{id}}"]} reads it{{/lore}}.{{#gist}} The lore's index says of it - {{gist}}{{/gist}}]
note_line: [Let go: {{name}}, {{tokens}} tokens. window {"bring_back": ["{{name}}"]} brings it back whole{{#lore}}, and lore_read {"ids": ["{{id}}"]} reads it{{/lore}}. Your note: {{note}}]
at_hand: [At hand{{#changed}}, changed since you last held it{{/changed}}: {{name}}, {{tokens}} tokens{{#title}}, {{title}}{{/title}}. window {"bring_back": ["{{name}}"]} brings it whole, after your work, when your work needs it.]
replaced: [{{name}} as it stood here, {{tokens}} tokens, has left your window: it is handed to you again further on, as it stands now.]
ledger: Your window as of your last request, {{tokens}} tokens with your opening instructions and tools, holds {{count}} things:
nothing: Your window holds nothing after your opening instructions and tools.
item: {{name}}: {{#prompt}}a slice of the prompt ({{slice}}){{/prompt}}{{#lore}}a lore entry, {{title}}{{/lore}}{{#briefing}}a section of the briefing{{/briefing}}{{#given}}an item given by name{{/given}}{{#carry}}what the session carries{{/carry}}{{#call}}the result of {{tool}}{{/call}}{{#loaded}}a tool that tool_search loaded{{/loaded}}{{#work}}your work from call {{from}} to call {{to}}{{/work}}{{#window}}{{#room_part}}the part {{room_part}} of the shared window {{room}}{{/room_part}}{{#conversation}}what has been said in the shared window {{room}}{{/conversation}}{{^room_part}}{{^conversation}}the shared window {{room}}, opened{{/conversation}}{{/room_part}}{{/window}}{{#part}}{{#earlier}}, an earlier whole text of reply:{{part}}{{/earlier}}{{^earlier}}, the part {{part}} of the reply draft whole{{#edits}} as it stood before reply_edit changed it (changes since: {{edits}}){{/edits}}{{/earlier}}{{/part}}, {{tokens}} tokens, age {{age}}, {{#carried}}carried{{/carried}}{{#let_go}}let go{{#note}} with your note{{/note}}{{/let_go}}{{#at_hand}}at hand, not laid whole{{/at_hand}}{{#inside}}inside {{within}}, which is let go{{/inside}}{{#gone}}not in your window{{#handoff}} since your handoff{{/handoff}}{{#summary}} since a compaction summarized it{{/summary}}{{/gone}}.
let_go: {{name}} is let go from your next call: its {{tokens}} tokens become a line of {{line}}.
noted: {{name}} is let go from your next call, your note in its place: its {{tokens}} tokens become {{line}}.
back: {{name}} comes back {{^partly}}whole {{/partly}}at your next call{{#partly}}, with {{inside}} inside it still let go{{/partly}}: its line of {{line}} tokens becomes its {{tokens}}.
back_after: {{name}} comes back whole at your next call, after your work so far: {{added}} tokens more.
tool_let_go: {{name}}, a tool of {{tokens}} tokens, is let go from your next call: it is no longer offered to you, and tool_search with its name loads it again.
tool_noted: {{name}}, a tool of {{tokens}} tokens, is let go from your next call, your note of {{line}} tokens kept with it: it is no longer offered to you, and tool_search with its name loads it again.
tool_back: {{name}}, a tool of {{tokens}} tokens, is offered to you again from your next call, called by its own name.
native_change: On your model this change spares later calls nothing, since the tool keeps its place in your conversation where the cache reads it; it costs one block of {{tokens}} tokens, once, at your next call.
unknown: {{name}} is not in your window as of your last request; window with nothing asked lists what is.
unreadable: {{name}} cannot be brought back: its text could not be read from where it is kept. It stays listed as it was. If your work needs what it held, read it again from where it came.
shared_no_member: {{who}} names nobody who can be a member of {{window}}{{#near}}; the nearest there are: {{near}}{{/near}}. Nothing was changed.
already: {{name}} is let go already.
not_let_go: {{name}} is not let go: it is carried whole.
inside: {{name}} stands inside {{within}}, which is let go; bring that back first.
reversed: {{name}} names its last call before its first.
twice: {{name}} is asked for twice before your next call; the first stands.
handoff: From your next call you go on in a fresh window: your opening instructions, your tools{{#loaded}} (those you loaded among them: {{loaded}}){{/loaded}} and your note{{#keeps}}, with {{kept}} whole{{/keeps}}. Everything else leaves the window and can be brought back.
handoff_unknown: {{name}} is not in your window, so it is not kept.
spared: From your next call each call is spared {{spared}} tokens ({{saved}} at the cached weight of {{cached_weight}}), and that call writes {{following}} tokens to the cache again, once ({{cost}} at the write weight of {{write_weight}}).
added: From your next call each call carries {{added}} tokens more, and that call writes {{following}} tokens to the cache again, once ({{cost}} at the write weight of {{write_weight}}).
no_window: There is no window of yours to change here.
made: You made the shared window {{window}}, which lasts {{#turn}}this turn{{/turn}}{{#scene}}the scene{{/scene}}{{#chat}}the chat{{/chat}}{{#parts}}, with {{parts}} parts{{/parts}}; you are its owner. window {"open": ["{{window}}"]} opens it into your window.
members_changed: The members of {{window}} changed:{{#added}} added {{added}};{{/added}}{{#removed}} removed {{removed}};{{/removed}} the members it has now are in it when it is opened.
locked: {{#part}}The part {{part}} of {{window}} is locked{{/part}}{{^part}}{{window}} is locked whole{{/part}}: from now on only you, its owner, write {{#part}}that part{{/part}}{{^part}}its parts{{/part}}, and each such write of yours takes a reason and is kept as an amendment.
opened: {{window}} opens in your window at your next call, after your work so far: {{parts}} parts{{#said}} and {{said}} lines said{{/said}}{{#role}}; you are its {{role}}{{/role}}. What others change in it reaches you at each call after, until you close it.
closed: {{window}} leaves your window at your next call, and what others change in it no longer reaches you.
not_open: {{window}} is not open in your window.
wrote: You wrote the part {{part}} of {{window}} whole: its version {{version}}, {{length}} characters.
edited: You mended the part {{part}} of {{window}}: its version {{version}}, {{length}} characters.
amended: You amended the locked part {{part}} of {{window}} as its owner: its version {{version}}, kept with your reason - {{reason}}
write_nothing: Nothing was written to {{part}} of {{window}}: give text for the whole part, or old and new for a passage of it.
no_shared: There are no shared windows here.
shared_no_window: There is no shared window named {{window}} here. A name is words of letters, digits, - and _, joined by / for a window inside another; a window whose life is the turn needs a turn.
shared_stale: The change you asked for no longer fits {{window}}. Check how it stands before deciding what to do.
shared_unavailable: I could not verify the change you asked for in {{window}}. Check the window before trying again.
shared_committed_unavailable: Your change to {{window}} is saved. I cannot show you the result here. Do not repeat the change.
shared_exists: A shared window named {{window}} is there already.
shared_not_member: You are not a member of {{window}}.
shared_not_writer: You read {{window}}; its owner and its writers write in it.
shared_not_owner: Only the owner of {{window}}{{#owner}}, {{owner}},{{/owner}} does that.
shared_owner_stays: {{owner}} owns {{window}} and stays its owner: the owner is not removed, and is not added as anything else.
shared_locked: {{#part}}The part {{part}} of {{window}}{{/part}}{{^part}}{{window}}{{/part}} is locked; only its owner, {{owner}}, writes it now.
shared_no_part: {{window}} has no part named {{part}}. A part is named with letters, digits, - and _; a new one is written whole, with text.
shared_unmatched: The passage you gave does not stand in the part {{part}} of {{window}}; give it exactly as it stands.
shared_ambiguous: The passage you gave stands {{times}} times in the part {{part}} of {{window}}; give more of it, or all: true to change every place.
shared_no_reason: {{#part}}The part {{part}} of {{window}}{{/part}}{{^part}}{{window}}{{/part}} is locked: as its owner you amend it with a reason that says why.
piece_item: {{name}}: your work in turn {{turn}}{{#scene}}, scene {{scene}}{{/scene}}: your own words {{words}} tokens, your thinking {{thinking}}, the arguments of your calls {{args}}, and the answers to them {{answers}}
scene_item: {{name}}: everything you lived in the scene {{scene}}, {{pieces}} {{#one}}piece{{/one}}{{^one}}pieces{{/one}} of your work, {{tokens}} tokens
thinking_item: {{name}}: your own thinking in {{piece}}, {{tokens}} tokens
under_way: The work under way: your own words {{words}} tokens, your thinking {{thinking}}, the arguments of your calls {{args}}, and the answers to them {{answers}}.
scene_closed: A scene has closed. What you hold, each thing with its size: {{things}}. The scene that is over stays whole until you put it down.
net_before: Your window has passed {{at}} tokens, and the oldest of your work is about to be summarized: {{names}}. What is summarized is kept whole and comes back by its name.
net_done: The oldest of your work was summarized: {{names}}, {{tokens}} tokens, now {{summary}} tokens. Each piece comes back whole by its name.
let_go_by: [{{#owner}}The player{{/owner}}{{^owner}}{{by}}{{/owner}} let this go for you{{#why}}: {{why}}{{/why}}. {{name}}, {{tokens}} tokens. window {"bring_back": ["{{name}}"]} brings it back whole.{{#note}} A note on it: {{note}}{{/note}}]

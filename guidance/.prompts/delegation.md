---
description: The words an agent is told about the agents it starts with delegate and task and talks to with agent_message - the line before a sub-agent's answer, and after it, where the answer to delegate or agent_message is too long to give whole, its receipt (what the agent used, which lines of which file hold its whole answer and how many tokens, that its start follows cut, and the line file_read reads on from); why one ended without answering, what it could not be given, what an agent that plays a character named and could not hand on (withheld - it hands on only what it holds or could read itself), a purpose its definition does not have, a call that started nobody (too many deep, too many at once, a profile its definition does not let it start, or more given than its model has room for), a message to an agent that ended with the turn's reply, what came of dropping an agent's writes with agent_drop, and what a start would hand over when delegate or job_start asks for a preview (a line before, then a line for each name with its size and who named it, for each name nobody could find, for each name withheld, and for each name left out); what task answers (a line of how many pieces started; that no notes file could be shared where the pieces were to share one and the host gives no folder they may all write in; then for each piece a line of what it used and which lines of which file hold its whole answer before its answer cut to a receipt, or why it was not started; the heading each piece's whole answer has in that file; and why a piece cannot be a fork or play whom it was asked to); the answer a fork finds to the call that started it and to the other calls of the same message; the line before the answer of a reader, the agent that answers a question a reading tool was asked with (read), and why nobody answered one (no_reader); what say and listen answer, and delegate, task and agent_message where they reach a standing session (a session's answer comes after the same answered line; a piece said to a session, with where its whole answer is (piece_session); why a session ended its stretch without an answer (said_ended); a question a session asks back (said_asked); the answers of the members words into a shared window woke (said_window); where words that were not waited for wait, and when they will be taken (said_given); words that reached nobody (said_off); words to oneself (said_self); a window that took no words (said_refused); whom an agent's definition lets it speak to (speaks); nothing waiting for listen (listen_none); a name given to listen that has no session (listen_nobody); and each line listen gives (heard)); a shared window named as given that could not be read (missing_window) - and how a message of the chat, the head of a lore entry, who may know the entry, and a folder named as a file (by what is in it) are laid out in what an agent is given by name, a sub-agent or the lead. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words; on some connections the model is then shown its provider's own note that the tool gave nothing, such as "(no tool output)". After dropped, drop_flipped gives the current outcome of each other change affected by the drop. The application supplies text. Without the line, its words stand alone. A question a sub-agent asks is laid out by question.md.
format: lines
---
answered: {{agent}} answered:
receipt: {{agent}} made {{calls}} model calls, sent {{sent}} tokens and wrote {{written}}. Its whole answer is lines {{from}} to {{to}} of {{file}}, {{tokens}} tokens in all. Only the first {{shown}} tokens of it follow here; file_read gives the rest, from line {{next}}.
stopped: {{agent}} was stopped before it answered. By then it had made {{calls}} model calls and {{tools}} tool calls.{{#wrote}} What it last wrote: {{wrote}}{{/wrote}}
limit: {{agent}} reached its limit on {{limit}} per {{per}} before it answered: {{value}}, against {{max}}{{#is.time}} (milliseconds){{/is.time}}{{#is.callTime}} (milliseconds){{/is.callTime}}. By then it had made {{calls}} model calls and {{tools}} tool calls.{{#wrote}} What it last wrote: {{wrote}}{{/wrote}}
limit_floor: {{agent}} stopped before it answered: of its limit of {{max}} on {{limit}} per {{per}}, {{left}} was left{{#is.tokens}} once its next call's prompt was counted{{/is.tokens}}, less than the least room an answer is given ({{floor}} tokens), so that call was not made. By then it had made {{calls}} model calls and {{tools}} tool calls.{{#wrote}} What it last wrote: {{wrote}}{{/wrote}}
failed: {{agent}} could not go on: {{#model}}a call to its model failed{{/model}}{{^model}}the system that runs it failed{{/model}}.
missing: {{agent}} was not given {{ref}}: it could not be found.
missing_window: {{agent}} was not given {{ref}}: there is no shared window of that name, or {{agent}} is not a member who may read it.
withheld: {{agent}} was not given {{ref}}: you play a person, and hand on only what you hold or could read yourself.
no_purpose: {{agent}} has no purpose {{for}}{{#listed}}: its purposes are {{purposes}}{{/listed}}{{^listed}}: its own files name none{{/listed}}. It was handed what its files give a start that names no purpose.
no_agent: There is no agent definition named {{agent}}.
no_model: {{agent}} was not started: there is no model for it to run on.
no_handle: No agent you started this turn goes by {{agent}}.
busy: {{agent}} is still at work. What it says comes back to the call that set it going.
dropped: What {{agent}} wrote this turn was dropped.
drop_flipped: Dropping that work also changed another result. {{text}}
not_dropped: What {{agent}} wrote this turn could not be dropped.
depth: {{agent}} was not started: it would stand {{value}} deep, and {{max}} is the most allowed.
agents: {{agent}} was not started: this turn has started {{value}} agents, and {{max}} is the most allowed.
ended: {{agent}} ended when this turn's reply went out, so it cannot be messaged now.
too_large: {{agent}} was not started: what it is given is {{size}} tokens, and its model has room for {{room}}.{{#attachments}} {{name}} is {{tokens}} tokens.{{/attachments}}
preview: Nobody was started. {{agent}}{{#for}}, started for {{for}},{{/for}} would be handed {{tokens}} tokens of what it is given by name.{{#unknown}} It has no purpose {{for}}{{#listed}} (its purposes are {{purposes}}){{/listed}}, so it would be handed what its definition gives a start that names no purpose.{{/unknown}}
preview_item: {{ref}}: {{tokens}} tokens, {{#definition}}named by its definition{{/definition}}{{#caller}}added by you{{/caller}}{{#pin}}pinned for it by the player{{/pin}}.
preview_missing: {{ref}}: it could not be found, so it would not be handed over.
preview_withheld: {{ref}}: it would not be handed over, since you play a person and hand on only what you hold or could read yourself.
preview_left: {{ref}}: its definition names it, and you leave it out.
chat_message: #{{index}} {{name}}{{#hidden}} (hidden){{/hidden}}{{#summarized}} (summarized){{/summarized}}{{#outside_story}} (outside the story){{/outside_story}}: {{text}}
lore_entry: {{title}} ({{source}})
lore_known_by: Known only to {{names}}.
lore_gate: Known only to whoever passes its gate, {{gate}}, which {{#open}}holds{{/open}}{{^open}}does not hold{{/open}} now.
folder: {{path}} is a folder.{{#empty}} It holds no files.{{/empty}}{{^empty}} Its files, each by its path and size:{{/empty}}
folder_file: {{path}}{{#bytes}} ({{bytes}} bytes){{/bytes}}
folder_more: These are the first {{max}} of its files; it holds more.
task_none: No piece was given, so nobody was started.
task: {{started}} of {{count}} pieces were started; each came back as follows.
notes_none: No notes file was shared: this work has no folder that all its pieces may write in, so each piece worked alone.
piece: {{agent}}{{#name}} ({{name}}){{/name}} made {{calls}} model calls, sent {{sent}} tokens and wrote {{written}}.{{#file}} Its whole answer is lines {{from}} to {{to}} of {{file}}, {{tokens}} tokens{{#cut}}; its first {{shown}} follow{{/cut}}.{{/file}}
piece_heading: ## {{agent}}{{#name}} ({{name}}){{/name}}
piece_not_started: {{#name}}{{name}}: {{/name}}{{why}}
piece_stopped: {{#name}}{{name}}: {{/name}}{{agent}} was stopped before it started.
piece_session: {{agent}}{{#name}} ({{name}}){{/name}} answered from its own continuing session.{{#file}} Its whole answer is lines {{from}} to {{to}} of {{file}}, {{tokens}} tokens{{#cut}}; its first {{shown}} follow{{/cut}}.{{/file}}
not_allowed: {{agent}} was not started: {{#closed}}the player has closed whom you may start, in {{file}}{{#level}} ({{level}}){{/level}}{{/closed}}{{^closed}}you may start {{#listed}}{{starts}}{{/listed}}{{^listed}}no agent{{/listed}}{{/closed}}.
fork_other: {{agent}} was not started: a fork is of your own definition, {{definition}}.
fork_none: {{agent}} was not started as a fork: there is no work of yours for it to start from.
fork_plays: {{agent}} was not started as a fork: a fork is you at work on a piece, and you play nobody, so it cannot play {{asked}}. Leave fork out to start an agent that plays {{asked}}.
plays_held: {{agent}} was not started: you play {{plays}}, so what you start plays {{plays}} too, not {{asked}}.
started_as_own: You play {{plays}}, so {{agent}} was started as an instance of your own definition, playing {{plays}}, and not as {{asked}}.
started: {{#one}}{{names}} has started{{/one}}{{^one}}{{count}} have started: {{names}}{{/one}}. You go on meanwhile: each answer comes back as words said to you, and listen with until waits for those you name.
started_not: {{#name}}{{name}}: {{/name}}{{agent}} could not start: {{why}} The others started.
helper_answer: {{agent}}{{#name}} ({{name}}){{/name}}, which you started, has ended, and answers:
helper_failed: {{agent}}{{#name}} ({{name}}){{/name}}, which you started, did not finish: {{#stopped}}it was stopped{{/stopped}}{{#limit}}it reached one of its limits{{/limit}}{{#failed}}its work failed{{#why}}: {{why}}{{/why}}{{/failed}}{{#cut}}a restart cut it off{{/cut}}.{{#wrote}} What it last wrote: {{wrote}}{{/wrote}}
fork_here: This is the call that started you, a fork of the agent that made it. What follows is your own task.
fork_elsewhere: This call's answer went to the agent that made it, not to you.
read: {{agent}} read what you asked about and answers:
no_reader: Your question was handed to nobody: {{#agent}}there is no agent definition named {{agent}} to answer it{{/agent}}{{^agent}}no agent is set to answer questions here{{/agent}}. Call the tool again without the question and read it yourself.
said_given: {{to}}{{#line}} ({{line}}){{/line}} has your words. {{#at_work}}It is at work, and they are laid before it at its next request.{{/at_work}}{{#inbox}}They wait for it to work next.{{/inbox}}{{#woken}}They woke it, and it has begun on them.{{/woken}} What it says back comes as words said to you, which listen gives you.
said_off: Your words reached nobody: {{#no_session}}there is no session {{to}} to take them{{#near}}; the nearest there are: {{near}}{{/near}}{{/no_session}}{{#left}}the turn they were said in is no longer in the story{{/left}}{{#stopped}}{{to}} was stopped{{/stopped}}.
said_committed_unavailable: Your words are in {{window}}. I cannot tell you who received them. Do not send them again.
said_window: {{#none}}Your words are in {{window}}{{#line}} ({{line}}){{/line}}; no member was woken by them.{{/none}}{{^none}}Your words are in {{window}}{{#line}} ({{line}}){{/line}}, and each member they woke answered.{{/none}}
said_asked: {{agent}} asks you{{#window}} in {{window}}{{/window}} before it goes on:
said_ended: {{agent}} ended its work on your words without an answer: {{#stopped}}it was stopped{{/stopped}}{{#limit}}it reached one of its limits{{/limit}}{{#failed}}its work failed{{#why}}: {{why}}{{/why}}{{/failed}}{{#cut}}a restart cut it off{{/cut}}{{#reset}}it handed off to a fresh window before it answered{{/reset}}{{#nothing_to_answer}}its work ended with nothing to answer{{/nothing_to_answer}}{{#asked}}it stopped to ask{{/asked}}{{#working}}it is still at work{{/working}}.{{#back}} Your words are back in its inbox, and are taken up when it next works.{{/back}}{{#said}} What it last said:{{/said}}
said_failed: The work your words to {{to}} began did not finish: {{#stopped}}it was stopped{{/stopped}}{{#limit}}it reached one of its limits{{/limit}}{{#failed}}it failed{{#why}}: {{why}}{{/why}}{{/failed}}{{#cut}}a restart cut it off{{/cut}}.{{#back}} Your words are back in its inbox, and are taken up when it next works.{{/back}}
said_not_laid: {{to}} plays a person, and was not laid {{refs}}: a person is laid only what they could read themselves. It was given {{#one}}its name{{/one}}{{^one}}their names{{/one}} and nothing more.
hear_nobody: {{who}} is no member of {{window}} that a line wakes{{#near}}; its members are {{near}}{{/near}}. Your words are in the window, and woke nobody by that name.
said_self: {{to}} is you: say speaks to another session, or into a shared window.
said_refused: Nothing was said into {{window}}: {{#no_window}}there is no shared window of that name{{/no_window}}{{#not_member}}you are not a member of it{{/not_member}}{{#not_writer}}you may not write in it{{/not_writer}}{{#locked}}it is locked{{/locked}}.
speaks: You do not speak to {{to}}: {{#closed}}the player has closed whom you may speak to, in {{file}}{{#level}} ({{level}}){{/level}}{{/closed}}{{^closed}}your definition lets you speak to {{#listed}}{{speaks}}{{/listed}}{{^listed}}nobody{{/listed}}{{/closed}}.
listen_none: Nothing was said to you that you have not heard, and nobody you woke is at work.
listen_nobody: There is no session {{who}}, so nothing is heard from it{{#near}}; the nearest there are: {{near}}{{/near}}.
heard: {{#owner}}The player{{/owner}}{{^owner}}{{from}}{{/owner}}{{#window}} in {{window}}{{/window}}{{#urgent}} (urgent){{/urgent}}: {{text}}

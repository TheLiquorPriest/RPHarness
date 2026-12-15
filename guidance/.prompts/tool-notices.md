---
description: The words an agent is told about its tool calls - what RPH's own tools answer, what a call is answered with when it did not run (a tool the host no longer offers, arguments that do not fit or are not JSON, a limit), never began, came past the count of calls in an answer or its tool failed, what a message to a sub-agent is answered with when it came past that agent's count of messages, the notes given beside a tool's own answer about a rule on it or about keeping its whole or about arguments it was sent that the agent is not handed, which were left out before it ran (left_out), the line under a text a reading tool gave in part or by its gist (pull_part, pull_past, pull_gist, pull_no_gist - how much is shown of how much, and the call that reads the rest), what a reading tool answers a reader that asks it a question of its own (question_none), what file_read answers when it is asked for lines, a part, the gist or a question of a picture's file (picture_range), what a tool's answer that holds no words says, what a tool of the player's own (a command, an address or a server's tool) answers when it ran out of time, answered more than is read, answered with what is not JSON, failed by its command's code or its address's status, sends a secret that is not set, or has a server that could not be started or reached, that stopped during the call, that sent nothing for as long as a call may go without a word from its server (server_silent), or that waits for the player to sign in to it (server_sign_in), what stands in place of a part of a server's answer that is sound, that names a resource and does not give it, or that is data which is neither text nor a picture (mcp_audio, mcp_resource_link, mcp_binary), what a tool that reads a server's resources answers when the server it names offers none or has no such resource (no_server, no_resource), what a tool that needs a chat answers in a job that belongs to none, what skill_load answers for a skill that is off for the agent that asks (skill_off) and for one whose whole text already stands before it, always before it or put there by a rule in this turn, which it does not give again (skill_before), a search that stopped before it looked everywhere, what the player said to an agent at work, what stands in place of an answer or of a thing attached to words that is too large to lay whole (door, with its outline in door_outline, door_outline_item and door_outline_more; door_attached), what a read that was put into a window answers (into_written, into_not), what an agent is told when a request that would not fit its model was rescued (rescued), and the words of the two arguments every reading tool takes (whole_argument, into_argument) - and why a turn or a job ended failed when its session file could not be written (session_unwritten, the end of a job's report and the reason a turn's run failed; over is there when the run was stopped because the lines held passed the setting sessions.maxUnwrittenMiB), or when its session's record, written by an earlier version, could not be opened (session_copy_failed where the copy kept before the record is brought to this version's form could not be made, session_behind where a host that only reads met the record first, session_refused where the record could not be brought to this version's form). One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words, and is then sent with the line empty_answer; delete the line of a note beside a tool's own answer and the answer goes with no note. Delete empty_answer or pictures_answer and such an answer goes as it is; on some connections the model is then shown its provider's own note, such as "(no tool output)" or "(see attached image)". Delete said and the player's words go to the agent bare, with nothing to say they are the player's. For say to @player, player_shown reports a message sent without waiting. The line player_answered gives the answer in text, or the go_on flag for a reply with no words. Without that line the answer stands alone. The line player_unanswered reports a question closed without an answer. Delete session_unwritten and such a run still ends failed, with no words for why. Delete session_copy_failed, session_behind or session_refused and such a run ends failed with the name of its cause alone. Delete whole_argument or into_argument and that argument is declared to the model with no words.
format: lines
---
failed: {{tool}} failed.
unfinished: {{tool}} was stopped before it finished. Its effects may have outlasted the interruption. Check what changed and use any result already recorded. Repeat a change only if you can verify that it never took effect. If you cannot tell, leave that change pending and say what remains uncertain.
not_started: {{tool}} did not run: a limit was already spent when it was called, so it never started.
rule_unasked: A rule on what {{tool}} answered could not be asked. The answer stands as it is.
not_kept: The whole of {{tool}}'s answer could not be kept, so no file holds what was left out.
past_answer_count: {{tool}} was not run: the count of tool calls in one answer is {{max}}, and this call is past it.
past_message_count: {{agent}} was not run: the count of messages it is sent after its first answer is {{max}}, and this one is past it.
said: The player said to you while you were at work: {{words}}
player_shown: Your message is available to the player. This call did not wait for an answer.
player_answered: {{#go_on}}The player says go on, with no words of their own.{{/go_on}}{{^go_on}}The player answered, “{{text}}”{{/go_on}}
player_unanswered: The question closed without an answer from the player.
not_held: You hold no tool named {{tool}}.
not_held_reachable: {{tool}} is not in your own list of tools, but it is within your reach: {{#loads}}tool_search with its name loads it, and you then call it by that name{{/loads}}{{^loads}}call it through tool_use by that name, and tool_search tells you what it takes{{/loads}}.
withdrawn: {{tool}} was not run: it is not offered any more. It was among your tools when this session began.
invalid: {{tool}} was not run: {{#unparsed}}the arguments you sent are not JSON, so none could be read.{{#parameters}} It takes {{parameters}}.{{/parameters}} What was sent: {{arguments}}{{/unparsed}}{{^unparsed}}the arguments you sent do not fit what it takes.{{#misfits}} {{argument}} {{#missing}}is missing{{/missing}}{{^missing}}does not fit{{/missing}}{{#choices}}; it takes one of {{choices}}{{/choices}}.{{/misfits}}{{#parameters}} It takes {{parameters}}.{{/parameters}}{{/unparsed}}
left_out: {{tool}} ran without {{arguments}}: it takes no such argument from you, so what you sent there was left out.
cut_short: {{tool}} was not run: your message reached its length limit, so its arguments may be cut short. Call it again.
not_switched_on: {{tool}} was not run: {{name}} {{#waiting}}waits for the player to switch it on{{/waiting}}{{^waiting}}is switched off{{/waiting}}.
never: {{tool}} was not run: it writes to {{lane}}, where the player allows no writes.
declined: {{tool}} was not run: the player said no.{{#reason}} Their reason: {{reason}}{{/reason}}
clipped: [{{shown}} of {{length}} characters shown; {{left}} left out{{#reports_left}}, among them {{reports_left}} of its {{reports}} reports{{/reports_left}}.{{#path}} The whole answer is in {{path}}.{{/path}}]
pull_part: [Lines {{from}} to {{to}} of {{lines}} shown, about {{shown}} of {{tokens}} tokens. {{tool}} reads more: how part with start and end, or how whole.]
pull_past: [It has {{lines}} lines, about {{tokens}} tokens, and none of them is among the lines asked for.]
pull_gist: [Its gist, as the record holds it. The whole is about {{tokens}} tokens in {{lines}} lines: {{tool}} reads it with how whole, or a part of it with how part, start and end.]
pull_no_gist: [No gist of it is kept, so its first line is shown. The whole is about {{tokens}} tokens in {{lines}} lines: {{tool}} reads it with how whole, or a part of it with how part, start and end.]
question_none: {{tool}} handed your question to nobody: a question is answered by a reader, and you are given none (a reader has none of its own). Call it again without the question and read it yourself.
missing: There is no file at {{path}}.
folder: {{path}} is a folder. List what is in it with file_find.
empty: {{path}} is empty.
past_end: {{path}} has {{lines}} lines.
picture_range: {{path}} is a picture, which is read whole or not at all: call file_read with its path and nothing else.
refused_yours: Agents do not write at {{path}}. Notes go in {{writable}}; the rest of the files are read, never written.
refused_generated: {{path}} is kept by the system for agents to read, not to write. Notes go in {{writable}}.
refused_mounted: {{path}} is in a shared level of files, which agents read and never write. Notes go in {{writable}}.
refused_outside: {{path}} is outside the files you can see. Notes go in {{writable}}.
refused_link: {{path}} passes through a link, and links are never followed. Notes go in {{writable}}.
refused_invalid: {{path}} is not a path. Notes go in {{writable}}.
no_file: There is no file at {{path}} to change.
not_file: {{path}} is a folder, not a file.
no_match: The text{{#edit}} of edit {{edit}}{{/edit}} to replace is not in {{path}}.
several: The text{{#edit}} of edit {{edit}}{{/edit}} to replace is in {{path}} {{matches}} times. Give more of the text around it{{^edit}}, or replace them all{{/edit}}.
overlap: Two of the edits ({{edits}}) cover the same text in {{path}}, so none was made.
unchanged: Nothing changed in {{path}}: the new text is the same as what it replaces.
wrote: Wrote {{path}} ({{bytes}} bytes).
appended: Added to {{path}} ({{bytes}} bytes now).
edited: Changed {{path}} ({{bytes}} bytes now).
deleted: Deleted {{path}}.
now_text: {{path}} now reads ({{lines}} lines):
now_stretch: Lines {{from}} to {{to}} of {{path}} now read:
now_line: {{line}}: {{text}}
now_removed: The lines were taken out of {{path}}. It now has {{lines}} lines; the cut is at line {{at}}.
needs: {{op}} needs {{fields}}.
none_found: Nothing found.
hit_file: {{path}}{{#tokens}}, about {{tokens}} tokens{{/tokens}}
hit_folder: {{path}}/
hit_line: {{path}}:{{line}}: {{text}}
stopped_limit: This stopped at {{max}} results, and there are more. Narrow it: {{#list}}give the path of a deeper folder.{{/list}}{{#glob}}give the path of a folder, or a closer glob.{{/glob}}{{#grep}}give the path of a folder, a glob for the files, or a closer pattern.{{/grep}}
stopped_large: {{files}} files over {{bytes}} bytes were not searched. Read one with file_read, a few lines at a time, or give the path of the file.
stopped_cut: {{lines}} of these lines were cut to {{chars}} characters. Read the file at that line with file_read to see it whole.
stopped_time: This ran out of time after {{ms}} milliseconds, so it did not look everywhere. Narrow it: give the path of a folder{{#grep}}, a glob for the files, or a closer pattern{{/grep}}.
bad_pattern: {{pattern}} is not a pattern that can be searched for.
todo: {{open}} open, {{done}} done.
no_writer: No reply was written: {{^writer}}your definition names no agent to write it{{/writer}}{{#writer}}{{writer}}, the agent your definition names to write it, {{#missing}}has no definition{{/missing}}{{#off}}is switched off{{/off}}{{#broken}}has a definition that does not load{{/broken}}{{^missing}}{{^off}}{{^broken}}cannot be used{{/broken}}{{/off}}{{/missing}}{{/writer}}.
no_draft: There is no draft to release yet.
part_written: {{writer}}, which agent_message reaches as {{agent}}, wrote the part {{part}}{{#again}} again, in its place{{/again}}: part {{order}} of {{count}} of this turn's reply draft{{#file}}, kept whole in {{file}}{{/file}}. It reads:
part_edited: Changed the part {{part}}{{#times}} in {{times}} places{{/times}}: {{chars}} characters now{{#file}}, whole in {{file}}{{/file}}. Where the change stands, it reads: {{at}}
part_replaced: The part {{part}} now holds the text you gave: {{chars}} characters{{#file}}, whole in {{file}}{{/file}}.
part_unmatched: The part {{part}} is not changed: the passage in old does not stand in it as written.
part_several: The passage in old stands in the part {{part}} {{times}} times. Give more of the text around it, or replace them all.
part_unasked: The part {{part}} is not changed: give old and new, or text.
no_part: There is no part {{part}} in this turn's reply draft{{#part_count}}; its parts are {{parts}}{{/part_count}}{{^part_count}}; it has none yet{{/part_count}}.
part_name: {{part}} cannot name a part of the reply: a part's name is letters, digits, - and _.
writer_busy: {{writer}} is still at work on what it was last asked; what it writes comes back to that call.
second_reply: The reply for this turn has already gone out. Nothing more goes to the chat.
released: The reply went out.
released_through: The reply went out through {{through}} ({{parts}}); the reply stays open for the rest.
parts_off: Release part by part is off: nothing went out, and the draft stays as it is. Leave through out to send the whole draft.
part_out: The part {{part}} has already gone out, and is not changed by this turn.
not_written: {{writer}} gave no reply{{#failed}}: a call to its model failed{{/failed}}{{#limit}}: it reached its limit on {{hit.limit}} per {{hit.per}}, {{hit.value}} against {{hit.max}}{{/limit}}{{#stopped}}: it was stopped{{/stopped}}.
not_written_floor: {{writer}} gave no reply: of its limit of {{hit.max}} on {{hit.limit}} per {{hit.per}}, {{hit.left}} was left{{#hit.is.tokens}} once its next call's prompt was counted{{/hit.is.tokens}}, less than the least room an answer is given ({{hit.floor}} tokens), so its call was not made.
empty_answer: {{tool}} answered with nothing.
pictures_answer: {{tool}} answered with these pictures alone.
pictures_fitted: [The pictures in {{tool}}'s answer were fitted to what your model takes: made smaller, converted, or left out where one could not be made ready.{{#fitted}} Pictures it holds now: {{fitted}}.{{/fitted}}{{#left}} Pictures left out: {{left}}.{{/left}}]
timed_out: The wait for {{tool}} ended after {{seconds}} seconds without an answer. Check what took effect and use any result already recorded. Repeat a change only if you can verify that it never took effect. If the outcome is uncertain, report that and leave the change pending.
answer_cut: {{tool}} answered with more than {{bytes}} bytes, the most that is read, so its answer was not read.
not_json: {{tool}} answered with something that is not JSON{{#said}}: {{said}}{{/said}}
command_exit: {{tool}} failed: its command ended with code {{code}}.{{#said}} It said: {{said}}{{/said}}
http_status: {{tool}} failed: its address answered {{status}}.{{#said}} It said: {{said}}{{/said}}
secret_unset: {{tool}} was not run: the secret {{secret}} it sends as {{header}} is not set. The player sets it on the Connections page.
server_failed: {{tool}} was not run: its server {{server}} could not be started or reached.
server_stopped: The server {{server}} stopped during the call to {{tool}}. A new call will start the server again. Check what took effect and use any result already recorded. Repeat a change only if you can verify that it never took effect. If the outcome is uncertain, report that and leave the change pending.
server_silent: The server for {{tool}} sent no answer or progress for {{seconds}} seconds. Check what took effect and use any result already recorded. Repeat a change only if you can verify that it never took effect. If the outcome is uncertain, report that and leave the change pending.
server_sign_in: {{tool}} was not run: its server {{server}} waits for the player to sign in to it{{#origin}}, and the sign-in waits for the player to switch on {{origin}}, which it calls{{/origin}}.
mcp_audio: [A part of {{tool}}'s answer is sound ({{mime}}), which is not laid before you.]
mcp_resource_link: [{{name}}: a resource of {{server}} that this answer names and does not give{{#description}} ({{description}}){{/description}}{{#mime}}, {{mime}}{{/mime}}{{#size}}, {{size}} bytes{{/size}}{{#read}}. {{read}} reads it, with server {{server}} and uri {{uri}}{{/read}}{{^read}}, at {{uri}}. Its server offers no way to read it{{/read}}.]
mcp_binary: [{{uri}} is {{bytes}} bytes of data that is neither text nor a picture{{#mime}} ({{mime}}){{/mime}}, so it is not laid before you, and nothing of it is kept.]
no_server: {{tool}} was not run: {{server}} is no server of the player's that offers resources.{{#servers}} Those that do: {{servers}}.{{/servers}}
no_resource: {{tool}} found nothing: {{server}} has no resource at {{uri}}.
no_chat: {{tool}} did nothing: this job belongs to no chat, so there is no chat for it to read or write.
skill_off: skill_load did nothing: the skill {{name}} is off for you, so its text is not given.
skill_before: skill_load loaded nothing: the skill {{name}} is already set out whole before you. Work by it.
session_unwritten: The session file {{path}} could not be written ({{reason}}){{#over}}, and the run was stopped when the lines held for it passed the {{most}} MiB allowed{{/over}}. Its lines are held, and go out with the next write that lands.
session_copy_failed: The session's record {{path}} was written by an earlier version of the application. Before it is brought to this version's form a copy of it is kept, and the copy could not be made ({{cause}}). Nothing of the record was changed, and the next turn tries again.
session_behind: The session's record {{path}} is in the form an earlier version of the application wrote ({{version}}; this version's is {{current}}). It is read here only once the application that writes it has opened it. Nothing of it was changed.
session_refused: The session's record {{path}} could not be brought to this version's form ({{cause}}). Nothing of it was changed, and the copy kept beside it holds it as it was.
door: [{{tool}} answered {{tokens}} tokens ({{chars}} characters{{#pictures}}, pictures: {{pictures}}{{/pictures}}), more than is laid before you unless you ask for the whole ({{door}} tokens).{{#asked}} You asked: {{asked}}.{{/asked}}{{#done}} The call was carried out: do not make it again to see its answer.{{/done}} The whole is kept in {{path}}.{{#file_read}} file_read with that path reads a part of it (by lines){{#read_question}}, answers a question of it (question){{/read_question}}{{#read_into}}, puts it or a part of it into a window of yours (into){{/read_into}}{{#read_whole}}, or brings it whole (whole true){{/read_whole}}.{{/file_read}}{{#again}} Call {{tool}} again with whole true for the whole{{#into}}, or with into to put it into a window of yours{{/into}}.{{/again}}{{#pictures_kept}} Its pictures are not shown either. Each is kept in a file of its own:{{#pictures_at}} {{path}}{{/pictures_at}}.{{#file_read}} file_read with a picture's path brings that picture back.{{/file_read}}{{/pictures_kept}}]
door_outline: [Its outline:]
door_outline_item: [{{#line}}line {{line}}: {{/line}}{{text}}{{#count}} ({{count}}){{/count}}]
door_outline_more: [{{left}} more lines of its outline are left out.]
door_attached: [{{name}} is {{tokens}} tokens, more than is laid before you whole ({{door}} tokens).{{#window}} window {"bring_back": ["{{name}}"]} brings it whole.{{/window}}{{#file_read}} file_read reads a part of it at {{path}}.{{/file_read}}]
into_written: [{{tool}}'s answer, {{tokens}} tokens, is in {{window}}{{#part}}, its part {{part}}{{/part}}{{#made}}, a window made for it that lasts {{#turn}}this turn{{/turn}}{{#scene}}the scene{{/scene}}{{#chat}}the chat{{/chat}}{{/made}}{{#replaced}}, in place of what that part held{{/replaced}}. It is not in your context.]
into_not: [{{tool}}'s answer was not written into {{window}}: {{#not_yours}}it is not a window of your own{{/not_yours}}{{#locked}}it is locked{{#yours}}, and a call with into gives no reason for writing past a lock{{/yours}}{{/locked}}{{#no_turn}}there is no turn here for a window to last, so name scene or chat as its life{{/no_turn}}{{#bad_name}}that cannot be a window's name{{/bad_name}}{{#taken}}the name is taken{{/taken}}{{#bad_part}}{{part}} cannot be a part's name{{/bad_part}}{{#gone}}the window is no longer there{{/gone}}{{#failed}}the window could not be made{{/failed}}. It follows here.]
rescued: This request would not fit your model, so the largest answers it held were turned into their lines, the largest first: {{names}}.{{#window}} Each comes back whole by its name (window with bring_back).{{/window}}{{#file_read}} file_read reads a part of each at the path its line gives.{{/file_read}}
whole_argument: True for the whole answer, whatever its size.
into_argument: A window of yours to put the answer in, in place of your context - name; part, a part of it to write or replace; life (turn, scene or chat), for a window this call makes.

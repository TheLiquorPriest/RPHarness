---
description: The wording of every notice an agent can be shown. One notice per line, a name, a colon, then its text. Change the words freely. Delete a line and that notice is no longer shown. A notice states a fact; it asks for nothing.
format: lines
---
file_changed: You changed {{path}} since this session opened. The copy in the opening block no longer stands. Its whole current text follows.
file_off: {{path}} has been switched off since this session opened. The copy in the opening block no longer stands.
guidance_changed: What your opening block is made from changed since your earlier work in this session, so the opening block above was made afresh from the files as they stand now.{{#changed}} Changed: {{changed}}.{{/changed}}{{#off}} Switched off: {{off}}.{{/off}}{{#skills}} The list of skills is another.{{/skills}} Your earlier work in this session was done under the old text.
prompt_unmapped: This preset's prompt has not been mapped yet. The whole prompt is in front of you as always. Its parts cannot be named until it is mapped.
prompt_shape: The prompt's shape has changed since it was mapped: {{what}}. Nothing is stopped by this.
migrated_chat: This chat was carried over from the earlier build. Its state, cast and story record are as that build left them. {{carried}}
unplayed: Messages {{range}} were added to the chat without a turn of yours.
edited: Message {{message}} was edited after its turn.
deleted: {{count}} turn(s) were deleted since the last one.
swipe_flipped: An earlier reply ({{message}}) was changed to another of its swipes. The turns after it were applied again on it. {{dropped}}
job_finished: A job finished: {{job}}. {{outcome}}
job_interrupted: A job was interrupted by a restart: {{job}}. It had done: {{done}}
change_awaiting: A change is waiting for the player's yes or no: {{what}}
panel_request: From a panel: {{what}}
depth_asked: The player asked for this turn to be played {{depth}}.
pictures_left_out: The prompt held {{count}} picture(s). This model does not take pictures, so they were left out.
history_trimmed: Messages {{range}} did not fit this model's window and were left out. {{covered}}
previous_run_stopped: The last turn's work was still going when this one began, and was stopped where it stood. What it had recorded is kept.
resumed_turn: Your work on this turn was cut off and now goes on from where it stood. Everything above is your own work as you left it; nothing in it is done twice.{{#is.failed}} It was cut off when a model call failed after its tries.{{/is.failed}}{{#is.stopped}} It was cut off when the player stopped it.{{/is.stopped}}{{#is.limit}} It was cut off at one of the turn's limits.{{/is.limit}}{{#is.restart}} It was cut off by a restart.{{/is.restart}}{{#changed}} You now run on {{connection}}{{#model}}, {{model}}{{/model}}{{#effort}}, at effort {{effort}}{{/effort}}.{{/changed}}{{#back}} It goes on from your call {{call}}. What your tools wrote after that call stands, {{writes}} writes in all: read what the record holds before you write any of it again.{{/back}}{{#cutOff}} A call that was under way when the work was cut off is answered as cut off: make it again if you still need what it was for.{{/cutOff}}{{#lossy}} Your earlier thinking could not be kept; your calls, their answers and what you wrote are as they were.{{/lossy}} This turn still owes the player its reply.

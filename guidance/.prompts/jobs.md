---
description: The words an agent is told by the job tools. job_start - that the job was started; that the purpose it named is not one its agent's definition has; what its agent was not given, a line for each name nobody could find; that the player has switched jobs off; that the limit on jobs in a day, or on the jobs one turn or one job may start, was reached; that jobs have spent the tokens allowed them in a day; that no agent and task were given; that the caller's definition does not let it start that agent. job_start, job_read and job_cancel - that there is no job of the id named in this chat. job_start - that the job named to start again is not one that can be. job_list - a line for each job, a line when there are none, a line when more are left out. job_read - the job's state, its task, what its agent was not given, and its report or that it has none. job_cancel - that the job was stopped, that it had ended already, or that the player started it. carried_on, resumed and resumed_after - the messages a job's agent goes on under, sent after its own earlier work. carried_on says it was given more after it stopped at one of its limits (the limit it reached, and how much more of each it was given); resumed says a restart cut its work off and the player resumed it; resumed_after says the player went on with work that failed, was canceled or was cut off by a restart, on what he chose, with `is.<cause>` (`failed`, `cancelled`, `restart`), `changed` (with `connection`, and `model` and `effort` where they were named), `back` (with `call` and `writes`), `cutOff` and `lossy`, as the notices' resumed_turn has them. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words; on some connections the model is then shown its provider's own note that the tool gave nothing, such as "(no tool output)". Delete carried_on, resumed or resumed_after and the agent goes on with no message. Why no agent could be started, and what a job's agent would be handed when job_start asks for a preview, are said in the words of delegation.md.
format: lines
---
started: Job {{job}} was started: {{agent}} works on it in the background{{#queued}} once a place is free{{/queued}}.
no_purpose: {{agent}} has no purpose {{for}}{{#listed}}: its purposes are {{purposes}}{{/listed}}{{^listed}}: its definition names none{{/listed}}. It was handed what its definition gives a start that names no purpose.
missing: {{agent}} was not given {{ref}}: it could not be found.
day_limit: No job was started: {{value}} jobs were started in the last day{{#connection}} on {{connection}}{{/connection}}, and {{max}} is the most allowed.
run_limit: No job was started: this {{#job}}job{{/job}}{{^job}}turn{{/job}} has started {{value}} jobs, and {{max}} is the most allowed.
day_tokens: No job was started: what jobs sent and wrote in the last day counts as {{value}} tokens, and {{max}} is the most allowed.
off: No job was started: the player has switched jobs off.
no_task: No job was started: it needs an agent and a task, or the job to start again.
not_allowed: No job was started: you may start {{#listed}}{{starts}}{{/listed}}{{^listed}}no agent{{/listed}}, and {{agent}} is not among them.
no_job: There is no job {{id}} in this chat.
not_again: Job {{id}} is {{state}}: only a job that was interrupted, failed or canceled can be started again.
none: No job has been started in this chat.
listed: {{id}}: {{agent}}, {{state}}{{#repeats}}, started again from {{repeats}}{{/repeats}}. {{brief}}
more: {{count}} are listed; older jobs are left out.
read: Job {{id}}: {{agent}}, {{state}}{{#repeats}}, started again from {{repeats}}{{/repeats}}{{#limit}}, stopped at its limit on {{limit}}{{/limit}}.
brief: Task: {{brief}}
report: Report: {{report}}
no_report: It has no report.
cancelled: Job {{id}} was stopped.
cancel_ended: Job {{id}} had ended already: it is {{state}}.
not_yours: Job {{id}} was started by the player, and the player stops it.
carried_on: You stopped at your limit on {{limit}}, and you have been given more.{{#calls}} Calls: {{calls}} more.{{/calls}}{{#tokensIn}} Tokens sent: {{tokensIn}} more.{{/tokensIn}}{{#tokensOut}} Tokens written: {{tokensOut}} more.{{/tokensOut}}{{#tokens}} Tokens in all: {{tokens}} more.{{/tokens}}{{#time}} Time: {{time}} more seconds.{{/time}} Go on from where you stood.
resumed: Your work was cut off by a restart, and the player has resumed it. Go on from your last call. A call you were told did not finish may have done its work or not: check before you do it again.
resumed_after: Your work on this job was cut off and now goes on from where it stood. Everything above is your own work as you left it; nothing in it is done twice.{{#is.failed}} It was cut off when a model call failed after its tries.{{/is.failed}}{{#is.cancelled}} It was cut off when the player canceled it.{{/is.cancelled}}{{#is.restart}} It was cut off by a restart.{{/is.restart}}{{#changed}} You now run on {{connection}}{{#model}}, {{model}}{{/model}}{{#effort}}, at effort {{effort}}{{/effort}}.{{/changed}}{{#back}} It goes on from your call {{call}}. What your tools wrote after that call stands, {{writes}} writes in all: read what the record holds before you write any of it again.{{/back}}{{#cutOff}} A call that was under way when the work was cut off is answered as cut off: make it again if you still need what it was for.{{/cutOff}}{{#lossy}} Your earlier thinking could not be kept; your calls, their answers and what you wrote are as they were.{{/lossy}}

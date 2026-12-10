---
description: The words of the session tool's answers - what another session holds, what was asked of it or done to its window, that its work was held, let go on or stopped, and why a thing could not be done. One line per name, a name, a colon, then its text.
format: lines
---
holds: {{session}} holds {{tokens}} tokens in {{count}} {{#one}}thing{{/one}}{{^one}}things{{/one}}{{#tell}}, against the {{tell}} at which it is told its size{{/tell}}, the largest first:
holds_item: {{name}}: {{what}}, {{tokens}} tokens{{#let_go}} (let go: a line of {{line}}){{/let_go}}
holds_doing: {{#at_work}}It is at work{{#on}} on {{on}}{{/on}}.{{/at_work}}{{^at_work}}It is at rest.{{/at_work}}{{#ordered}} It last put itself in order {{ordered}}.{{/ordered}}
tidy_said: {{session}} was asked to put itself in order. It does so itself, as a piece of its own work; what it says back comes as words said to you.
let_go_done: Let go for {{session}}: {{names}}, {{tokens}} tokens in all. At its next piece of work it finds a line saying that you did this{{#why}}, and why{{/why}}; each thing comes back to it whole by its name.
handed_off: {{session}} goes on in a fresh window from its next piece of work, from your note{{#keeps}}, with {{kept}} whole{{/keeps}}. It finds a line saying that you did this{{#why}}, and why{{/why}}; everything it held comes back to it by name.
not_held: {{name}} is not in {{session}}'s window; read lists what is.
paused: {{session}} is held before its next request. Whoever waits on it waits meanwhile.
resumed: {{session}} goes on.
stopped: The piece of work {{session}} was doing is stopped. What it had recorded stands, and whoever waited on it is told in words that it was stopped.
idle: {{session}} is not at work, so there is nothing to {{#pause}}hold{{/pause}}{{#stop}}stop{{/stop}}.
none: There is no session {{session}}{{#near}}; the nearest there are: {{near}}{{/near}}.
self: {{session}} is you: this tool steers another session. window is how you go over what you hold yourself.
not_yours: {{what}} is not yours to do to {{session}}: {{#members}}you hold pause and stop for the members of the shared windows you own, and {{session}} is not one of them{{/members}}{{^members}}your own files give you no such right over another session{{/members}}.
needs: Name the session, and one of read, tidy, let_go, handoff, pause or stop.

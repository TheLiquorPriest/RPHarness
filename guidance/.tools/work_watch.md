---
description: When to use work_watch and what each argument means.
doing: choosing which changes to follow
arguments:
  assignment: The assignment id.
  rev: The current revision of the assignment.
  mode: Choose passive to check later, wake to hear about a change when idle, interrupt to hear about it during work, or unsubscribe to stop following.
  changes: The changes to follow. Give at least one when starting a watch.
  checkEveryMs: How often to check, in milliseconds, within the limits for this work.
  subscription: For unsubscribe, give the subscription id and leave out changes and checkEveryMs.
---
Follows changes while you go on with other work. Choose the events you need, such as a question or a completed piece. A check with no news needs no reply.

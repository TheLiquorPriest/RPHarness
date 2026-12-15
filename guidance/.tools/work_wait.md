---
description: When to use work_wait and what each argument means.
doing: waiting for work
arguments:
  assignment: The assignment id.
  rev: The current revision of the assignment.
  kind: Choose one for a single piece, named for all the pieces you name, any for the first to finish or all for the whole set.
  pieces: Give one id for one or a list of distinct ids for named. You can also narrow any or all to this list.
  after: For any, consider only finishes after this sequence, as a decimal string.
  until: An absolute deadline in milliseconds since the Unix epoch. It ends your wait and leaves the work alone.
---
Waits on existing work until it answers or something needs attention. You can wait again on the same assignment after doing other work. Check what finished and which results are current before using them.

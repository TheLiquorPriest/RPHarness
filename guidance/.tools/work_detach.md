---
description: When to use work_detach and what each argument means.
doing: ending a wait
arguments:
  assignment: The assignment id.
  rev: The current revision of the assignment.
  join: The id of your open wait.
---
Ends just that wait. The pieces can keep running. Use work_read to check them or work_wait to wait again.

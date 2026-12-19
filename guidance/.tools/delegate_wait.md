---
description: Wait for background tasks started from this conversation.
doing: waiting for delegated work
arguments:
  taskIds: One or more task IDs returned by background delegations.
  policy: Choose any to resume when one task ends or allSettled to wait for every task.
---
Wait for all listed tasks by default. With `any`, the result includes the tasks that have already ended and the rest can continue. Check the status and result for each returned task ID.

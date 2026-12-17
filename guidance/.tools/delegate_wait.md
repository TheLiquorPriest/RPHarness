---
description: delegate_wait as the model is told it - how to wait for one or more background delegated workers.
doing: waiting for delegated work
arguments:
  taskIds: One or more task ids returned when the background delegates started.
  policy: Choose any to resume as soon as one worker settles, or allSettled to wait for every listed worker.
---
Suspends until the listed background delegated workers settle and returns their outcomes.

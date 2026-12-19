---
description: Examples of starting, steering and waiting for delegated tasks.
---
## Request an answer

Give the agent the relevant facts and tell it what you need back. Without `forkAt`, the new conversation starts without your prior messages.

    delegate {"agent":"analyst","prompt":"The two batches contain 14 and 19 items. Check the reported total of 32 and explain any discrepancy."}

## Run a review in the background

To share prior work, choose an entry ID from `window`. Here entry 18 contains the report.

    delegate {"agent":"reviewer","forkAt":18,"background":true,"prompt":"Check the report against the batch counts. List any discrepancies."}

Use the task ID from the result. For example, if the ID is 42, you can steer the review while it runs and wait for the outcome.

    delegate_control {"taskId":42,"action":"steer","text":"Include the corrected count for the second batch."}
    delegate_wait {"taskIds":[42],"policy":"allSettled"}

Use `followUp` to queue another instruction for an active task. Use `stop` to cancel it. To resume a finished task, use `continue` and keep the new task ID it returns.

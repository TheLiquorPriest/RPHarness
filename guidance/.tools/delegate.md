---
description: Give a task to another agent.
doing: delegating work
arguments:
  agent: The agent name.
  role: The agent's role for this task. Defaults to the agent name.
  prompt: The task, context and expected result.
  forkAt: An entry ID to inherit the conversation through that entry.
  background: Set to true to start the task and receive its ID immediately.
  wait: If supplied, use true for foreground work or false for background work.
---
Start a separate conversation for another agent. Give it a self-contained prompt or use `forkAt` to share history up to a specific entry. By default you receive the result when the agent finishes. With `background` set to true, keep the returned `taskId` for `delegate_control` and `delegate_wait`.

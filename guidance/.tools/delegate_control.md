---
description: Direct an existing background task.
doing: directing delegated work
arguments:
  taskId: The task ID returned by a background delegation.
  action: Choose steer, followUp, stop or continue.
  text: Required for steer and followUp. Optional when continuing a task.
---
Use `steer` to redirect active work, `followUp` to queue instructions, or `stop` to cancel. Once a task has ended, `continue` starts a new background task from its last entry. Use the new task ID for further control or waiting.

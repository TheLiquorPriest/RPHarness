---
description: delegate_control as the model is told it - how to steer, follow up, stop or continue a background delegated worker.
doing: controlling delegated work
arguments:
  taskId: The task id returned when the background delegate started.
  action: Choose steer to redirect an active worker, followUp to queue a next instruction, stop to cancel it, or continue to resume a settled worker from its latest entry.
  text: The instruction to send with steer, followUp, or continue.
---
Directs an existing background delegated worker without losing its conversation history.

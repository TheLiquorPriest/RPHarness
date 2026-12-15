---
description: When to use work_steer and what each argument means.
doing: sending a direction
arguments:
  assignment: The assignment id.
  rev: The current revision of this piece.
  piece: The piece id.
  text: What has changed and what the agent should do about it.
  urgent: Set true when the agent needs to hear this before it continues.
---
Sends new instructions to the agent working on this piece. For an open question use work_answer. Keep the message id to check delivery.

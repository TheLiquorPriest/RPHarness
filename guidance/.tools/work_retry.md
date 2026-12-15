---
description: When to use work_retry and what each argument means.
doing: retrying a piece
arguments:
  assignment: The assignment id.
  rev: The current revision of this piece.
  piece: The piece id.
---
Starts a new attempt at a failed or interrupted piece. Check earlier effects and the cause of the interruption first. Keep the results of pieces that already succeeded.

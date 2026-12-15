---
description: When to use work_result and what each argument means.
doing: reading a piece of work
arguments:
  result: The result handle in the chosen result or partial.
  from: The first UTF-16 position to read, counting from zero.
  to: The position just past the last one wanted.
  cursor: To continue, pass cursor and start at next, keeping result and to the same.
---
Reads an exact version. Check the piece for changes before you use the result. A partial shows progress and can still change. Keep missing ranges explicit.

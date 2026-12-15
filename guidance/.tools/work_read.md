---
description: When to use work_read and what each argument means.
doing: checking an assignment
arguments:
  assignment: The assignment id.
  rev: The assignment revision. Leave it out for current pieces or for events and check.
  section: Start with pieces. Choose events for the history or check for changes since an earlier check.
  after: For events or check, the last sequence you saw, as a decimal string. Leave it out to start at the beginning.
  join: For ready or pending, the id of the wait.
  joinRev: The revision of that wait.
  piece: For attempts, waits, partials, questions, effects or deliveries, the piece id.
  pieceRev: The revision of that piece on this assignment page.
  cursor: For another page pass next from the last page and keep the same selection.
  limit: The most entries to return.
---
Reads one part of the record. For joins or subscriptions give the assignment and its revision. For other details also give the piece or wait and its revision. A gap leaves the events in it unknown. Check deliveries to see whether a message you sent reached its destination.

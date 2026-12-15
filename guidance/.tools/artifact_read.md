---
description: When to use artifact_read and what each argument means.
doing: reading an artifact
arguments:
  artifact: The artifact’s id.
  rev: The exact version to read.
  mode: Choose part for the contents of a part, definition for the rules at this version, or attestations for locks and decisions.
  part: For part, the name of the part.
  from: The first UTF-16 position to read, counting from zero.
  to: The position just past the last one wanted.
  digest: For attestations, the content digest of this version.
  cursor: For part, pass cursor and start at next, keeping the same end. For attestations, pass next with the same arguments.
  limit: The most attestations to return.
---
Reads one version. For its definition give just the id, revision and mode. When a part comes in pieces, join consecutive ranges at the same revision before interpreting a structured value. Keep any gaps explicit.

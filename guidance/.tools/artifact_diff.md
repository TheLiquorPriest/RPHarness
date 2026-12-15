---
description: When to use artifact_diff and what each argument means.
doing: comparing artifact versions
arguments:
  artifact: The artifact’s id.
  rev: The exact version to read.
  compare: The version to compare with the first.
  at: The cut to read, if you have one.
  cursor: For another page, pass next from the last answer and keep the other arguments unchanged.
  limit: The most entries to return in one page.
---
Shows which parts changed between two versions of one artifact. Read the affected parts at both revisions before deciding whether a change matters.

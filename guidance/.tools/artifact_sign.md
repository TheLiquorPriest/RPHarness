---
description: When to use artifact_sign and what each argument means.
doing: recording a decision
arguments:
  artifact: The artifact’s id.
  definition: The full reference to the definition, including its revision and digest. Copy it from the workflow or the artifact.
  expectedRev: The current version you inspected. If it changed, read the changes before deciding what still applies.
  role: The role in which you act. It must be one you hold for this artifact.
  decision: Choose approve or decline for this version.
---
Records your decision on the exact version in the role you hold. Read it first. A decision on an earlier version does not settle a changed one.

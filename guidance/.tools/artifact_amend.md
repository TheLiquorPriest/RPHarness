---
description: When to use artifact_amend and what each argument means.
doing: amending a locked artifact
arguments:
  artifact: The artifact’s id.
  definition: The full reference to the definition, including its revision and digest. Copy it from the workflow or the artifact.
  expectedRev: The current version you inspected. If it changed, read the changes before deciding what still applies.
  lock: The reference to the lock on this version.
  reasonRef: The reference to the recorded reason for the amendment.
  relock: Ask to lock the amended version as part of the change.
  parts: One entry for each part you are writing.
  parts.key: The part’s name in the definition.
  parts.value: The entire new value for this part, in the form the definition calls for.
  parts.sources: The exact references you used for this value. Give an empty list if there were none.
---
Changes one or more locked parts for a recorded reason. Inspect the resulting version, the lock and any affected requirements before carrying on.

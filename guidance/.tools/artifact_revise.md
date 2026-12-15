---
description: When to use artifact_revise and what each argument means.
doing: revising an artifact
arguments:
  artifact: The artifact’s id.
  definition: The full reference to the definition, including its revision and digest. Copy it from the workflow or the artifact.
  expectedRev: The current version you inspected. If it changed, read the changes before deciding what still applies.
  parts: One entry for each part you are writing.
  parts.key: The part’s name in the definition.
  parts.value: The entire new value for this part, in the form the definition calls for.
  parts.sources: The exact references you used for this value. Give an empty list if there were none.
---
Replaces the named parts and keeps the rest. A successful edit gives a new revision. Work bound to an earlier one still names that version. For a locked artifact use artifact_amend.

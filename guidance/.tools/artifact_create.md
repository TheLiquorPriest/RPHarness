---
description: When to use artifact_create and what each argument means.
doing: starting an artifact
arguments:
  artifact: A new id for this artifact.
  definition: The full reference to the definition, including its revision and digest. Copy it from the workflow or the artifact.
  parts: One entry for each part you are writing.
  parts.key: The part’s name in the definition.
  parts.value: The entire new value for this part, in the form the definition calls for.
  parts.sources: The exact references you used for this value. Give an empty list if there were none.
---
Starts a versioned artifact from a definition. You can keep it independently of a turn or workflow. To use it for a pending requirement, bind the exact version you intend.

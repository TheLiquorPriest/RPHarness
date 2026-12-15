---
description: When to use artifact_bind and what each argument means.
doing: choosing an artifact for the work
arguments:
  artifact: The artifact’s id.
  definition: The full reference to the definition, including its revision and digest. Copy it from the workflow or the artifact.
  expectedRev: The current version you inspected. If it changed, read the changes before deciding what still applies.
  digest: The content digest of this exact version.
  bindingRev: The current revision of the work’s bindings.
  workflow: The complete reference to the workflow in force.
  contractDigest: The digest of its effective requirements.
  use: The id of the pending requirement to fill.
---
Selects this version for one pending requirement of the current work. Check the intended action with contract_check. A selected artifact may still need a lock or approval.

---
description: When to use artifact_lock and what each argument means.
doing: locking an artifact
arguments:
  artifact: The artifact’s id.
  definition: The full reference to the definition, including its revision and digest. Copy it from the workflow or the artifact.
  expectedRev: The current version you inspected. If it changed, read the changes before deciding what still applies.
  parts: All the part references from that version, in their original order.
  role: The role in which you act. It must be one you hold for this artifact.
---
Locks the exact version you checked. First read the parts and check them against the definition. Recheck any work that depends on the lock.

---
description: When to use artifact_share and what each argument means.
doing: changing access to an artifact
arguments:
  artifact: The artifact’s id.
  definition: The full reference to the definition, including its revision and digest. Copy it from the workflow or the artifact.
  expectedRev: The current version you inspected. If it changed, read the changes before deciding what still applies.
  aclRev: The access revision you checked.
  recipient: The id of the person or agent whose access you intend to change.
  rights: Their complete new set of rights from read, write, lock, sign, interpret, share and bind. An empty list withdraws their grant.
---
Replaces one recipient’s grant. Include every right they should keep. Share only what they are entitled to see and do.

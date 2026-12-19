---
description: Lock a reviewed artifact.
doing: locking an artifact
arguments:
  id: The artifact ID.
  revision: The exact current revision you reviewed.
---
Lock the artifact after checking its contents against the requirement. Pass its ID and the revision you read with `artifact_read`. If the revision has changed, review the new version before deciding whether to lock it.

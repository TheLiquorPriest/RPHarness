---
description: When to use contract_rebind and what each argument means.
doing: revising the work’s requirements
arguments:
  expectedRev: The last binding revision you checked. Use null only for verified absence.
  workflow: The complete reference to the workflow in force.
  contractDigest: The digest of its effective requirements.
  comparison: The reference to the review of the old selections against the new requirements.
  state: Use declared for a workflow with requirements or empty when the workflow explicitly has none.
  requirements: For declared, list every requirement once.
  requirements.use: The requirement’s id.
  requirements.state: Use bound to choose a version or pending to leave the choice open.
  requirements.artifact: For bound, the full reference to the chosen version. Omit it for pending.
  proof: For empty, the reference proving this workflow has no requirements.
---
Replaces the full set of requirements for this work after review. Compare the old and new definitions first. A missing or unreadable definition leaves the question open.

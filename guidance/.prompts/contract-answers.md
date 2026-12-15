---
description: What a check or a new selection tells the agent. Each line can use tool, status and result. A check describes the named action at the time of the call.
format: lines
---
invalid: Check the arguments and the definition before trying {{tool}} again. {{result}}
forbidden: You cannot do that or see that result here. {{result}}
unresolved: The record is incomplete. Leave the requirement open until you can verify it. {{result}}
stale: The version, permission or page has changed. Read the current record before you decide. {{result}}
unavailable: The requested material is unavailable. The missing part is still unknown. {{result}}
committed: The change is recorded. {{result}}
refused: The change was refused. Check the reason before continuing. {{result}}
conflict: The record differs from the one you used. Compare the two before making another change. {{result}}
uncertain: The outcome is unknown. Check the record before doing anything that could repeat the change. {{result}}
bindings: These are the selections for this work. {{result}}
resolved: These requirements are in force for the workflow. {{result}}
satisfied: The action meets its requirements at this revision. {{result}}
missing: A required part or selection is missing. Check who can supply it. {{result}}
unlocked: A required version still needs a lock from the person or agent responsible. {{result}}
approval_needed: This version still needs a decision from an authorized reviewer. {{result}}
changed_definition: The definition changed. Compare it with the one used for the current selections. {{result}}

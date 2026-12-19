---
description: Background job status, results and recovery instructions.
format: lines
---
started: {{agent}} started job {{job}} in the background.
listed: {{id}} · {{agent}} · {{state}} · {{brief}}
report: {{report}}
no_report: This job has no report.
cancelled: Job {{id}} was cancelled.
resumed: The user resumed this job. Check the record for completed work before continuing.
resumed_after: Continue from the last confirmed result.{{#cutOff}} A call was interrupted. Check what took effect before repeating it. If the outcome is uncertain, leave the change pending and report it.{{/cutOff}}

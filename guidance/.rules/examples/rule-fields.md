---
# Example for a host that evaluates rules. This file is inactive in examples/.
description: Flag unresolved decisions in a review before sharing the result.
title: Check unresolved decisions
agents: [lead, reviewer]
# Optional dependencies for this rule.
# needs: [REVIEW]
# Match the pattern in a reply or in the arguments passed to file_write.
condition: "\\bTBD\\b"
case: ignore
scope: [reply, arguments:file_write]
interrupt: always
hold: false
repeat: once per session
# Optional supporting material.
# skills: [review]
# Alternative triggers replace the pattern above. Choose one per rule.
# Ask a question about the text.
# question: Does the report treat an unconfirmed result as final?
# judge: reviewer
# Check a fact when a run ends.
# at: run-end
# fact: review.open > 0
# Or ask a host-approved command to check the session.
# command: "./check-review"
# Check periodically.
# every: 10
# For a rule with no trigger, specify which turns receive it.
# turns: [review]
---
Check the unresolved item against the workspace notes. If the evidence is incomplete, mark the decision as open and identify the information you need.

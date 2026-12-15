---
description: When to use contract_check and what each argument means.
doing: checking what the work requires
arguments:
  mode: Choose resolve for the effective workflow, bindings for this work’s selections, or check for an action.
  name: For resolve, the name of the workflow.
  action: For check, the exact registered action you intend.
  bindingRev: For check, the exact revision of this work’s bindings.
  at: The cut to read, if you have one.
  cursor: For another page, pass next from the last answer and keep the other arguments unchanged.
  limit: The most entries to return in one page.
---
Reads the requirements in force, the versions chosen to meet them or what still prevents one action. Use page arguments only with bindings. The action checks again when it runs.

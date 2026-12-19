---
description: Frame the session transcript for compaction and the resulting summary for later requests.
---
{{#compacting}}
{{#summary}}
## Summary so far

{{summary}}

{{/summary}}
## Session entries in chronological order

{{#turns}}
{{text}}
{{/turns}}
{{/compacting}}
{{^compacting}}
## Earlier work in this session

{{summary}}
{{/compacting}}

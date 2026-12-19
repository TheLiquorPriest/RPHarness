---
description: Classify a supplied passage against a yes-or-no criterion.
name: rule_question
means_yes: The passage satisfies the criterion.
means_no: The passage does not satisfy the criterion.
reply: reply
text: text
thinking: thinking
---
{{question}}

{{#about.reply}}Evaluate the reply shown to the user.{{/about.reply}}{{#about.text}}Evaluate the written text.{{/about.text}}{{#about.thinking}}Evaluate the supplied reasoning.{{/about.thinking}}

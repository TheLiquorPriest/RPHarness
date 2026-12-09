---
description: What a classifier that answers a rule's yes-or-no question (`question:`) is sent, where the player has named one - the rule's question (`question`), which of an agent's texts it is asked about (`about.reply`, `about.text` or `about.thinking`), and the rule's name (`rule`). The body is the question's instructions. `name` in this header is the name the question is sent under, `means_yes` and `means_no` say what each answer means, and `reply`, `text` and `thinking` name the text that is judged as the classifier is handed it. The classifier answers with how likely yes is, and the rule fires where that reaches its bar.
name: rule_question
means_yes: "Yes - what the question asks is so in the text."
means_no: "No - it is not so in the text."
reply: reply
text: text
thinking: thinking
---
{{question}}

{{#about.reply}}It is asked of the reply the player was shown.{{/about.reply}}{{#about.text}}It is asked of what was written.{{/about.text}}{{#about.thinking}}It is asked of what was thought.{{/about.thinking}}

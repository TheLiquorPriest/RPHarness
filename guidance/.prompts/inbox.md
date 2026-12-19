---
description: Messages and attachments delivered to this participant.
---
{{#words}}
## Incoming messages

{{#items}}
### From {{#owner}}the user{{/owner}}{{^owner}}{{from}}{{/owner}}{{#window}} in {{window}}{{/window}} at {{at}}{{#urgent}} (urgent){{/urgent}}

{{text}}
{{#attached}}

#### Attachment · {{name}}

{{text}}
{{/attached}}

{{/items}}
{{/words}}

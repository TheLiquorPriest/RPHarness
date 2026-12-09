---
description: tool_search as the model is told it - what the tool does, and what each of its arguments is.
doing: looking for a tool
arguments:
  words: What to look for - what the tool does, its name, or its family.
  limit: The most tools to give.
  guide: A tool's name or a family's, for its guide whole; words may then be left out.
---
{{^loads}}Finds the tools you can call through tool_use beyond your own, by words in their names, families and descriptions.{{/loads}}{{#loads}}Finds the tools you can use beyond your own, by words in their names, families and descriptions, and loads each one it shows: from your next call it is a tool of your own, called by its own name.{{/loads}} Each tool found comes with its name, its family, a line on what it does, and the arguments it takes. With `guide`, it gives that guide whole: everything a tool's description leaves out, or how a family's tools are called. A description that names its guide leaves things out: read the guide before a call that needs what the description does not say.

---
description: list_mcp_resource_templates as the model is told it - what the tool does, and what each of its arguments is.
doing: listing a server's resource templates
arguments:
  server: The server whose templates to list, a page at a time. Leave it out for every server's.
  cursor: The next page of that server's list, as the last answer gave it as nextCursor.
---
Lists the resource templates the player's MCP servers offer: a template is a uri with places to fill (its uriTemplate), and the server gives the resource for what is filled in. The answer is data. read_mcp_resource reads a resource by a uri made from one.

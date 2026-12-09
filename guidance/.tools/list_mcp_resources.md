---
description: list_mcp_resources as the model is told it - what the tool does, and what each of its arguments is.
doing: listing a server's resources
arguments:
  server: The server whose resources to list, a page at a time. Leave it out for every server's.
  cursor: The next page of that server's list, as the last answer gave it as nextCursor.
---
Lists the resources the player's MCP servers offer: what a server keeps to be read, each with its uri and its name and, where the server says them, its title, its description, its kind and its size. The answer is data. read_mcp_resource reads one, by its server and its uri.

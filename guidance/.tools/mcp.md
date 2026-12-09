---
description: How the three tools that read an MCP server's resources are called. It says how to call them, not when. Delete this file and an agent that holds them is given no such guide.
---
list_mcp_resources lists what the player's MCP servers keep to be read. With `server` it lists one server's, a page at a time, and `cursor` takes the next page. list_mcp_resource_templates lists the uris that have places to fill. read_mcp_resource takes `server` and `uri` and gives the resource: text as text, a picture as a picture.

    list_mcp_resources {"server": "harbor"}
    read_mcp_resource {"server": "harbor", "uri": "tide://tables/today"}

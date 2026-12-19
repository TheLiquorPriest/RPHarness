---
description: Find visible files across workspace and session layers.
doing: finding files
arguments:
  glob: A pattern for relative paths, such as notes/*.md.
  limit: The maximum number of matching paths to return.
---
Find files by path. Each match gives a relative path and the layer that supplies it. When the same path appears in several layers, you see the highest-priority match. Use `file_read` to read its text.

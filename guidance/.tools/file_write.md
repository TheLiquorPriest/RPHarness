---
description: Create or replace a text file in a writable layer.
doing: writing a file
arguments:
  path: The relative path of the file.
  layer: The target layer. Defaults to the highest-priority layer.
  text: The complete new contents.
  expectedDigest: The digest returned by file_read for the version you edited.
---
Write the entire file. Select a writable layer and pass `expectedDigest` when updating an existing file. A successful write returns the target layer and the new digest. For examples, request the `file_write` guide with `tool_search`.

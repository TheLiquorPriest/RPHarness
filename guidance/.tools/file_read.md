---
description: Read a text file and its digest.
doing: reading a file
arguments:
  path: The relative file path.
  layer: Optional layer to read, such as workspace or session.
---
Read the full text of the first visible file at this path, or specify a layer to read that version. The result includes the layer and a digest. When updating the file with `file_write`, pass that digest as `expectedDigest` to detect conflicting changes.

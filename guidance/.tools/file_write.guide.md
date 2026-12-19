---
description: Examples of creating a file and revising it without overwriting concurrent edits.
---
## Create a file

Choose a path and writable layer available to you. The shipped layer is read-only. A write without a digest can replace an existing file.

    file_write {"layer":"workspace","path":"notes/brief.md","text":"Review the batch totals.\n"}

## Update a file

Read the current version before changing it.

    file_read {"layer":"workspace","path":"notes/brief.md"}

Edit the returned text and supply the full result. Copy the exact digest from the read into `expectedDigest`. The example below uses the digest of the original line above, including its final newline.

    file_write {"layer":"workspace","path":"notes/brief.md","expectedDigest":"33105b9bc25415d09703bdc4c1998e84cbb87c5d61ab962b7e5518c1cc1bfa72","text":"Both totals match.\n"}

If the result is `digest_mismatch`, read the file again. Check the latest changes before deciding what to write. Keep the digest returned by a successful write for the next update.

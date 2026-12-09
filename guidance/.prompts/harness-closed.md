---
description: The words of the error a host is given when it asks the harness for something after the harness began to close (its code is harness_closed). entry is said when the host calls one of the harness's members that would start or change work, the member's name as entry (answer, talk, jobs.start, live.tell); database when something reads a session's database after the harness closed it, the session's id as session. No model reads these words, and a host tells the error by its code, never by them. Change the words freely. Delete a line and that error carries its code and what it refused alone.
format: lines
---
entry: The harness is closing, so {{entry}} was refused: once it begins to close it starts no work and changes nothing. It takes this again once it is started again.
database: The harness has closed, so the database of the session {{session}} was not opened again.

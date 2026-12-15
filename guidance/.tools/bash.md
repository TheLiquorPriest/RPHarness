---
description: How to submit one command to the host's restricted command runner.
doing: running a command
arguments:
  command: The command to run in the working folder the host provides. Leave out secrets.
  timeout: Seconds to wait for the command. A shorter limit set by the host still applies.
---
Runs one command in the restricted environment the host provides, if the player has allowed it. A successful result gives the exit code and the retained output. If the start of the output was left out, the result says so. A command can change files. A lost answer or an error leaves those changes uncertain. Check the result before you repeat any change.

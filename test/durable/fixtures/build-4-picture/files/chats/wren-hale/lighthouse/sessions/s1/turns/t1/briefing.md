# Briefing for this turn

- This turn: new.
- The chat's latest messages are this conversation's user and assistant turns, oldest first: each user turn a message of the player's, each assistant turn a reply.

## The prompt

This preset's prompt has not been mapped yet. The whole prompt is given to you in full, and its parts are named by place until it is mapped.

This turn's files are in sessions/s1/turns/t1/

## How the reply is marked

# The reply contract

- **An intent record,** when your instructions ask for one: between `<intent>` and `</intent>`, at the head of your first message.
- **The reply:** whatever the player should see goes between `<reply>` and `</reply>`. Nothing else you write reaches the chat. The replies among this conversation's assistant turns are shown unmarked, as the chat saved them; the reply you write is marked.
- One reply per turn. Within one message the text comes first and its calls after it. Calls may come before the reply, after it, or both.

Whatever language you write in, a name these instructions give you is written exactly as given: a tag, a file's path, the label of a line of the intent record, a field of a record, a tool and its arguments, an id.

A message of yours that makes no call ends your run.

This turn's folder: `sessions/s1/turns/t1/`
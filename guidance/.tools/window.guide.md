---
description: Examples of context changes, shared room edits and artifact review.
---
## Manage your context

Start with `window {}`. Use the entry IDs it returns. A preview can help you identify a result even when its full text is outside the current context.

    window {"action":"let_go","entryIds":[12],"text":"The review found two missing totals."}
    window {"action":"bring_back","entryIds":[12]}
    window {"action":"handoff","text":"Recheck the corrected totals against the source.","entryIds":[12,18]}

Restoring an entry you already carry leaves it in place. A handoff changes what you carry forward. It preserves the session record.

## Work in a shared room

Open a room listed in your inventory. Use its current revision when you write a part. If the revision has changed, open the room again and reconcile the changes.

    window {"open":"room/harbor"}
    window_write {"window":"room/harbor","part":"review","revision":7,"text":"Both totals match."}

## Lock a workflow artifact

Room revisions and artifact revisions are separate. Read the artifact and check the revision you intend to lock. If the review returned revision 3, use that exact value.

    artifact_read {"id":"report"}
    artifact_lock {"id":"report","revision":3}

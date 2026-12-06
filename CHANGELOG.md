# Changelog

What each published build of RPH added, changed and mended, newest first, in the terms of a host that embeds it and of the people who play on that host. A build's number is `A.B.C.D.aa`: series, release, build and patch. Each entry says what a host must do to take the build.

## 1.2.2.4.03 (patch of "Michel Delving", alpha), 6 Dec 2026

**Mended**

- **A wait into a shared window holds every member it wakes.** Since 1.2.2.4.01 each member's name was looked up just before that member was given the words, and a member whose stretch ended while a later name was still being found ended the wait with its own answer alone. Every name is now found first, every member found is put on the wait together, and only then are the words given.
- **A name among a window's members that finds nobody is told to the speaker.** That member is given nothing and makes no session; the others are given the words and answer as before; and after their answers the speaker reads, for each such name, the line a `say` to that name alone is answered with (`said_off`, with the nearest names where the host gives them). Where every name finds nobody, the answer is those lines alone and nobody is waited on.
- A wait into a window whose words could be given to no member answers at once that no member was woken (the `none` form of `said_window`). It used to wait until other words came into the window, which in a window with no other member meant the owner's.
- A wait is taken back when its words cannot be given (a lookup or a session's store that fails): the speaker's call fails with the cause, and the sessions it would have waited on are no longer held as busy.

**For a host**

- Nothing to do: the contract did not change. `say` into a window may now answer with one line more for each name `names.played` finds nobody for.
- Known, and unchanged by this patch: a wait into a window that is given to members and wakes none of them (leads only, or `wake` false or left out) waits on the window's next words. Where the only other member is itself waiting on the speaker, both wait until the turn is stopped.

## 1.2.2.4.02 (patch of "Michel Delving", alpha), 6 Dec 2026

**Mended**

- **What is new since a session last worked stays in its work.** In 1.2.2.4.01 every item handed again took the place of the one before it. That is right for an item that says how things stand, and wrong for one that says what has happened since: a session lost what it had been handed a stretch earlier. A host's view now says which of the two it gives, and a standing session keeps every copy of an item that adds where it was laid: the newest as `given:<name>`, each earlier one as a thing of its own, `earlier:<n>:given:<name>`, which its agent lets go and brings back like any other.

**For a host**

- `ContextBlock` may carry `adds: true`: what the block gives is added to what was handed under its name before, and never takes its place. A host marks so each view that gives what is new since a stretch (`AttachMoment.stretch`). A block without it is a state, replaced as in 1.2.2.4.01.
- A session played on 1.2.2.4.01 reads as it is: a copy that build replaced stays replaced, and the copy it kept becomes the first earlier one when the next piece comes.
- An item that adds and is also given at hand writes the provider's cache again from the stretch before at each new piece, because the earlier copy's line is made again under its new name. Given whole, nothing before the newest copy moves.

## 1.2.2.4.01 (patch of "Michel Delving", alpha), 6 Dec 2026

**Added**

- **Things at hand.** A name in a definition's `given:`, `purposes:` or `opening:` written `at-hand:<name>` is found as any other and never laid whole: it stands in the agent's window as one line (what it is, its size, the call that brings it whole), and the agent brings it whole with `window` when its work needs it. `at-hand:prompt:kind(<kind>)` gives each slice of the kind as a thing of its own. An agent that holds no `window` is given such an item whole.
- **A web search that fails says why.** `WebSearchPort.search` may fail with a cause (a status, a web page where results were asked for, no answer in time, unreachable, sent elsewhere), and `web_search` tells the agent that cause in the words of `.prompts/base-tools.md`.
- The setting `embedding.inputTokens`: how much of one text is sent to the embedding model.

**Changed**

- **What a standing session's stretch is handed is a thing of its window**, `given:<name>`, which its agent lets go and brings back. An item handed again because its text changed takes the place of the one before it, so a session holds each item once.
- A request of an agent that holds no tool is not written to the provider's cache: it makes one call, and nothing reads it again. The lead, a turn's writer and a standing session's stretch are read again and ask what the settings say, tools or none; an agent's own `agents.<definition>.cacheRetention` stands over this.
- A turn's writer is kept warm between the parts of a reply for as long as the reply is not released, as an agent that waits on others is.
- `repeat: once per session` counts for a standing session alone: a rule that fired for one character's session still fires once for another's.

**Mended**

- **A session named by a name.** `say`, `listen` and a shared window's members resolve `@<definition>:<name>` through the host to the session's key, as `delegate` does. A name the host finds nobody for makes no session and is answered with the nearest names.
- An embedding call no longer fails on one text longer than the model takes: the text is embedded from its start, and where the model still refuses it, it is cut again and sent again.
- A writer's records in the trace name its tier and lane.
- **A thing brought back into a window was laid again at every later stretch** of a standing session, and at each restart of a lead whose session is kept on a seat: one copy more each time. It is in the session's work once.
- A thing let go in an earlier stretch is found again by what stood in its place when it was kept, whatever the words of its line are now; one that cannot be found is listed as gone and still comes back.

**For a host**

- `NamesPort` may give the nearest names (`near`); a host that gives none is answered without them.
- A host that names a definition's items with `firstOff` names them with `marksOff`, which takes off `at-hand:` as well; both are in `rp-harness/helpers`, with `AT_HAND_MARK`.
- A host's web searcher fails with one of the contract's causes where it can tell one (`WebSearchCause`, as the error's `cause`); any other failure is worded as before.
- The trace's `window` event has one more action, `replaced`: the copy of a handed item that left when a newer one took its place.
- A host that replaces one of these files by name brings its copy up: in `.prompts/window.md` the lines `at_hand`, `replaced`, `unreadable` and `shared_no_member`, and `at_hand` in `item`; in `.prompts/delegation.md` the line `listen_nobody`, and `near` in `said_off`; in `.prompts/base-tools.md` the line `web_failed`; in `.tools/window.md` the sentences on handed items and on things at hand.
- A standing session's seat keeps each text its window holds once, in a document of a new kind (`rph.window-text`). Nothing an earlier build stored is changed or removed. A text that cannot be read from the store leaves its thing listed, answered with the line `unreadable`, and it comes back once the text can be read. A session this build has played is not for an earlier build to go on with.
- **A session an earlier build stored keeps the copies that build laid in it.** They are not things of its window, and where such an item later changes the older copy stays beside the new one until the session is compacted or opened afresh.
- A seat's record of each stretch still stores whole every message the window itself laid (a thing brought back after the work among them), once for each stretch. The requests carry it once.

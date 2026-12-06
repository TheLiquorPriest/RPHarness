# Changelog

What each published build of RPH added, changed and mended, newest first, in the terms of a host that embeds it and of the people who play on that host. A build's number is `A.B.C.D.aa`: series, release, build and patch. Each entry says what a host must do to take the build.

## 1.2.2.4.01 (patch of "Michel Delving", alpha), cut and not yet published

**Added**

- **Things at hand.** A name in a definition's `given:`, `purposes:` or `opening:` written `at-hand:<name>` is found as any other and never laid whole: it stands in the agent's window as one line (what it is, its size, the call that brings it whole), and the agent brings it whole with `window` when its work needs it. `at-hand:prompt:kind(<kind>)` gives each slice of the kind as a thing of its own.
- **A web search that fails says why.** `WebSearchPort.search` may fail with a cause (a status, a web page where results were asked for, no answer in time, unreachable, sent elsewhere), and `web_search` tells the agent that cause in the words of `.prompts/base-tools.md`.
- The setting `embedding.inputTokens`: how much of one text is sent to the embedding model.

**Changed**

- **What a standing session's stretch is handed is a thing of its window**, `given:<name>`, which its agent lets go and brings back. An item handed again because its text changed takes the place of the one before it, so a session holds each item once.
- A request of an agent that holds no tool is not written to the provider's cache: it makes one call, and nothing reads it again.
- A turn's writer is kept warm between the parts of a reply, as an agent that waits on others is.
- `repeat: once per session` counts for a standing session alone: a rule that fired for one character's session still fires once for another's.

**Mended**

- **A session named by a name.** `say`, `listen` and a shared window's members resolve `@<definition>:<name>` through the host to the session's key, as `delegate` does. A name the host finds nobody for makes no session and is answered with the nearest names.
- An embedding call no longer fails on one text longer than the model takes: the text is embedded from its start, and where the model still refuses it, it is cut again and sent again.
- A writer's records in the trace name its tier and lane.

**What a host does to take it**

- `NamesPort` may give the nearest names (`near`); a host that gives none is answered without them.
- A host that strips the `first:` mark with the harness's helper strips `at-hand:` with the same helper.
- A host's web searcher fails with one of the contract's causes where it can tell one; any other failure is worded as before.

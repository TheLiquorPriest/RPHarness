// What a harness answers once it began to close (`Harness.close`): an entry of the host's that would
// start or change work, called after that, and a read of a session's database after the harness
// closed it, fail at once with this error, which a host tells by its code (`harness_closed`) and
// never by its words. The words are the user's file's (`.prompts/harness-closed.md`, read at the
// levels every chat shares); where that file says nothing, the error carries its code and what it
// refused alone. Exported from the helpers module, beside the other errors a host tells apart.

/** The harness began to close: `entry` (a member's name as the host reaches it, `jobs.start`; `database` for a read of a session's database) was refused, and nothing of it ran. */
export class HarnessClosed extends Error {
  readonly code = "harness_closed";
  constructor(
    readonly entry: string,
    words: string,
  ) {
    super(words === "" ? `harness_closed: ${entry}` : words);
    this.name = "HarnessClosed";
  }
}

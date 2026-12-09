// The count (release 3.2.2's means, section 2.2): for each connection of each user, the ratio of
// characters to tokens that its provider's own reports of its last calls show, kept for the life of
// the process. Every count the harness makes from characters is made at it (the door, a request
// against its model's window, the sizes in a window's list, the sizes a session is told at); a
// connection that has reported no call yet is counted at the user's `tokens.charsPerToken`. A call
// is heard with the characters of the request its agent's runner made, as the estimate counts them,
// and the tokens its provider reported it came to, what it read from its cache and wrote to it
// included; one that sent a picture is not heard, since the estimate counts a picture as nothing.
// The runner's own characters are what is heard, not the transcript the model layer sends: the ratio
// calibrates the runner's estimate, so whatever the layer adds on the way (tools written as text, a
// line for an empty answer) is counted in it, and the next request's estimate comes out at the
// provider's count. `tokens.ratioCalls` says how many of a connection's last calls the ratio is
// taken from.

/** One call as it is heard: what it sent, in characters, and the tokens its provider said that came to. */
interface Heard {
  chars: number;
  tokens: number;
}

/** The ratios of every user's connections, by user and connection. */
export class Ratios {
  readonly #calls = new Map<string, Heard[]>();

  /** A call on a user's connection (by the name its runs know it by) that its provider reported: kept among the `keep` newest of that connection's. */
  heard(user: string, connection: string, chars: number, tokens: number, keep: number): void {
    if (!(chars > 0) || !(tokens > 0)) return;
    const key = keyOf(user, connection);
    const calls = this.#calls.get(key) ?? [];
    calls.push({ chars, tokens });
    if (calls.length > Math.max(1, keep)) calls.splice(0, calls.length - Math.max(1, keep));
    this.#calls.set(key, calls);
  }

  /** The characters to a token the connection's last calls show; undefined where it has reported none. */
  of(user: string, connection: string): number | undefined {
    const calls = this.#calls.get(keyOf(user, connection));
    if (calls === undefined || calls.length === 0) return undefined;
    let chars = 0;
    let tokens = 0;
    for (const call of calls) {
      chars += call.chars;
      tokens += call.tokens;
    }
    return chars / tokens;
  }

  /** The ratios of one user's connections, as an agent's runs ask and tell them: `keep`, the user's `tokens.ratioCalls` as it stands. */
  forUser(user: string, keep: () => number): ConnectionRatios {
    return {
      of: (connection) => this.of(user, connection),
      heard: (connection, chars, tokens) => this.heard(user, connection, chars, tokens, keep()),
    };
  }
}

/** One user's connections' ratios, by the name each connection's runs know it by (`RunsOn.connection`). */
export interface ConnectionRatios {
  of(connection: string): number | undefined;
  heard(connection: string, chars: number, tokens: number): void;
}

/** The characters to a token a count on `connection` is made at: its own reports' ratio where it has reported, else `charsPerToken`. */
export function ratioOn(terms: { charsPerToken: number; ratios?: ConnectionRatios }, connection: string): number {
  return terms.ratios?.of(connection) ?? terms.charsPerToken;
}

function keyOf(user: string, connection: string): string {
  return `${user}\n${connection}`;
}

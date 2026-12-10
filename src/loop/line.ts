// A count of places, with a line for one past it (§10.11: tool calls at once, sub-agents at once;
// release 1.2.2: agents at once in a chat): a place is taken at once where one is free, else in
// line, first come first served; a stop takes its waiter out of the line; a place freed goes to the
// first in line. The count may change while places are taken (a setting changed): more places go
// to those in line at once, fewer are taken back as places are freed. An agent that is no sub-agent
// of a team (a piece of a session's work, a job's first agent) holds its place as a `HeldPlace`,
// given back while it waits on others and taken again, in line, as its wait ends.

export class PlaceLine {
  #size: number;
  /** Places free now; below 0 after the count shrank under the places taken, until enough are freed. */
  #free: number;
  readonly #line: ((free: () => void) => void)[] = [];

  constructor(places: number) {
    this.#size = places;
    this.#free = places;
  }

  /** How many places it has. */
  get size(): number {
    return this.#size;
  }

  /** Makes it a line of `places` places: those in line take the new ones at once; where there are fewer, the places taken past them are not given out again as they are freed. */
  resize(places: number): void {
    this.#free += places - this.#size;
    this.#size = places;
    while (this.#free > 0 && this.#line.length > 0) {
      this.#free -= 1;
      this.#line.shift()!(this.#freer());
    }
  }

  /** Takes a place synchronously where one is free and nobody is in line before it; undefined otherwise. */
  tryTake(): (() => void) | undefined {
    if (this.#free > 0 && this.#line.length === 0) {
      this.#free -= 1;
      return this.#freer();
    }
    return undefined;
  }

  /**
   * Takes a place, at once where one is free and nobody is in line before it, else in line, after
   * `waits` is told. Gives what frees the place, or undefined where the signal stopped it first.
   */
  async take(signal: AbortSignal | undefined, waits: () => void): Promise<(() => void) | undefined> {
    if (signal?.aborted === true) return undefined;
    const free = this.tryTake();
    if (free !== undefined) return free;
    waits();
    const { promise, resolve } = Promise.withResolvers<(() => void) | undefined>();
    const stop = (): void => {
      const at = this.#line.indexOf(given);
      if (at >= 0) this.#line.splice(at, 1);
      resolve(undefined);
    };
    const given = (free: () => void): void => {
      signal?.removeEventListener("abort", stop);
      resolve(free);
    };
    this.#line.push(given);
    signal?.addEventListener("abort", stop, { once: true });
    return promise;
  }

  /** What frees a place once: to the first in line, or back to the count. */
  #freer(): () => void {
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      const next = this.#free >= 0 ? this.#line.shift() : undefined;
      if (next !== undefined) next(this.#freer());
      else this.#free += 1;
    };
  }
}

/**
 * The place one agent holds in a line while it works (a piece of a session's work, a job's first
 * agent): given back while it waits on agents it started or on words it said, and taken again, in
 * line, as its last wait ends, unless its work is over by then. Its signal takes it out of the line.
 * `lined` is told each time it must wait in the line for a place, and what it gives is called once
 * it has one or leaves the line (a job's time does not run while it waits there).
 */
export class HeldPlace {
  readonly #line: PlaceLine;
  readonly #signal: AbortSignal;
  readonly #lined: (() => () => void) | undefined;
  #free: (() => void) | undefined;
  /** It gave its place back to wait, and takes one again as its last wait ends. */
  #owed = false;
  #away = 0;
  #over = false;

  constructor(line: PlaceLine, signal: AbortSignal, lined?: () => () => void) {
    this.#line = line;
    this.#signal = signal;
    this.#lined = lined;
  }

  /** Takes its place, in line where none is free, after `waits` is told; false where its signal or its end took it out of the line first. */
  async take(waits: () => void = () => undefined): Promise<boolean> {
    if (this.#over) return false;
    let inLine: (() => void) | undefined;
    const free = await this.#line
      .take(this.#signal, () => {
        inLine = this.#lined?.();
        waits();
      })
      .finally(() => inLine?.());
    if (free === undefined) return false;
    if (this.#over || this.#away > 0) {
      free();
      this.#owed = !this.#over;
      return !this.#over;
    }
    this.#free = free;
    return true;
  }

  /** A wait begins: its place is another's until the last wait ends. Gives what ends the wait, once. */
  away(): () => Promise<void> {
    this.#away += 1;
    const free = this.#free;
    if (free !== undefined) {
      this.#free = undefined;
      this.#owed = true;
      free();
    }
    let back = false;
    return async () => {
      if (back) return;
      back = true;
      this.#away -= 1;
      if (this.#away > 0 || !this.#owed || this.#over) return;
      this.#owed = false;
      await this.take();
    };
  }

  /** Its work is over: the place it holds is freed, and none is taken again. */
  end(): void {
    this.#over = true;
    this.#owed = false;
    const free = this.#free;
    this.#free = undefined;
    free?.();
  }
}

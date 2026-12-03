// A count of places, with a line for one past it (§10.11: tool calls at once, sub-agents at once;
// release 1.2.2: agents at once in a chat): a place is taken at once where one is free, else in
// line, first come first served; a stop takes its waiter out of the line; a place freed goes to the
// first in line. The count may change while places are taken (a setting changed): more places go
// to those in line at once, fewer are taken back as places are freed.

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

  /**
   * Takes a place, at once where one is free and nobody is in line before it, else in line, after
   * `waits` is told. Gives what frees the place, or undefined where the signal stopped it first.
   */
  async take(signal: AbortSignal | undefined, waits: () => void): Promise<(() => void) | undefined> {
    if (signal?.aborted === true) return undefined;
    if (this.#free > 0 && this.#line.length === 0) {
      this.#free -= 1;
      return this.#freer();
    }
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

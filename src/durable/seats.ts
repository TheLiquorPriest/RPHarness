// The seats RPH holds open (build 2's design, §3): one for each root session whose database something
// is working on, found by the host's `DurablePort`. A turn, a job or a talk holds its root session's
// seat while it works; once nothing holds it, it stays open for `durable.idleSeconds`, so the next
// turn of a scene opens nothing again, and is then closed. One process opens a database once: every
// holder of the same root session shares its seat. At the harness's close every seat is closed.
import type { DurablePort, Log } from "../contract";
import { Seat } from "./seat";

/** What the seats are opened and kept by, as the latest holder read the settings (`durable.*`). */
export interface SeatSettings {
  /** Milliseconds a seat nothing holds stays open; absent: open while RPH runs. */
  idle?: number;
  /** Times in a row a task may be cut off by a crash before it ends; absent: no limit. */
  restartLimit?: number;
  progressMs: number;
  persistWithinMs: number;
  /** The page size of a database made now; absent: SQLite's own. */
  pageBytes?: number;
}

/** A root session: whose, in which chat, and which. */
export interface SeatOwner {
  user: string;
  chat?: string;
  session: string;
}

/** A seat held: let it go once the work is done. */
export interface HeldSeat {
  seat: Seat;
  release(): void;
}

interface Open {
  seat: Promise<Seat>;
  holds: number;
  timer: Timer | undefined;
}

export class Seats {
  readonly #port: DurablePort;
  readonly #log: Log;
  readonly #open = new Map<string, Open>();
  /** Each root session held at least once, by its owner, and its file: what `live` asks without asking the port, so a look at a session makes nothing. */
  readonly #files = new Map<string, string>();
  /** The settings the latest holder read, which what holds a seat with no run of its own (a session's lines, a page) is given. */
  latest: SeatSettings;

  constructor(port: DurablePort, log: Log, settings: SeatSettings) {
    this.#port = port;
    this.#log = log;
    this.latest = settings;
  }

  /** Whether something works on the root session's database now (a turn, a kept agent, a job): its file must be left where it is. Asks the host nothing. */
  live(owner: SeatOwner): boolean {
    const file = this.#files.get(ownerKey(owner));
    return file !== undefined && (this.#open.get(file)?.holds ?? 0) > 0;
  }

  /** The root session's seat, opened where it is not open, held until the answer's `release`. */
  async hold(owner: SeatOwner, settings: SeatSettings): Promise<HeldSeat> {
    this.latest = settings;
    const file = await this.#port.file(owner);
    this.#files.set(ownerKey(owner), file);
    let open = this.#open.get(file);
    if (open === undefined) {
      const seat = Seat.open({
        file,
        restartLimit: settings.restartLimit ?? Number.POSITIVE_INFINITY,
        progressMs: settings.progressMs,
        persistWithinMs: settings.persistWithinMs,
        ...(settings.pageBytes !== undefined ? { pageBytes: settings.pageBytes } : {}),
        report: (report) => this.#log.warn("pi durable reported a failure in a session's database.", { file, kind: report.kind, error: report.error instanceof Error ? report.error.message : String(report.error) }),
      });
      open = { seat, holds: 0, timer: undefined };
      this.#open.set(file, open);
      seat.catch(() => this.#open.delete(file));
    }
    const held = open;
    clearTimeout(held.timer);
    held.timer = undefined;
    held.holds += 1;
    const seat = await held.seat;
    let released = false;
    return {
      seat,
      release: () => {
        if (released) return;
        released = true;
        held.holds -= 1;
        if (held.holds > 0) return;
        // Nothing works on it now: the loops of the work that ended are let go, and the seat is closed once it has stayed idle.
        seat.forget();
        if (settings.idle === undefined) return;
        held.timer = setTimeout(() => {
          if (held.holds > 0 || this.#open.get(file) !== held) return;
          this.#open.delete(file);
          for (const [key, one] of this.#files) if (one === file) this.#files.delete(key);
          void seat.close().catch((error: unknown) => this.#log.error("A session's database could not be closed.", { file, error: error instanceof Error ? error.message : String(error) }));
        }, settings.idle);
        held.timer.unref?.();
      },
    };
  }

  /** How many seats are open now. */
  get size(): number {
    return this.#open.size;
  }

  /** Closes every seat, held or not: the harness is closing. */
  async close(): Promise<void> {
    const open = [...this.#open.values()];
    this.#open.clear();
    this.#files.clear();
    for (const one of open) clearTimeout(one.timer);
    await Promise.allSettled(open.map(async (one) => (await one.seat).close()));
  }
}

/** A root session's key among those held. */
function ownerKey(owner: SeatOwner): string {
  return JSON.stringify([owner.user, owner.chat ?? null, owner.session]);
}

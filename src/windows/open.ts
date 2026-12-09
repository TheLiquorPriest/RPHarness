// The shared windows a run reaches (release 1.2.2's design, section 6): named rooms an agent makes,
// whose life is the turn (kept in the turn's folder, `windows/<name>/`), the scene (the session's
// folder, `windows/<name>/`) or the chat (`Places.windows`, else the session's folder as a scene's),
// with members, parts with versions, a conversation and a lock. Its maker is its owner, who changes
// its members and alone writes what is locked, with a reason, as an amendment; its writers write and
// edit parts; its readers read; every member may speak into it, and the user into any window.
// Words said into a window are for its owner and its writers that are sessions (`hear`); a reader
// is never woken by them, and sees them in its own window with what else changed since it last
// looked (`since`). The turn's reply draft is the window `reply` (`reply()`), its parts where the
// draft keeps them. Every change is stored before it is answered, and told to the trace
// (`window_changed`), but for the user's words, which `LiveApi.tell` tells.
//
// The files are read again for each read and change, so that two runs of a chat at once (a turn and
// a job) each see what the other wrote; a window's changes in this run go one after another. What
// an agent's role in a window is (`role`) is answered at once, from the windows as this run last read
// them: every window of the turn, the scene and the chat is read when the run opens them.
import type { AgentRef, JsonObject, SharedWindowView, TraceEvent } from "../contract/index";
import type { Moves } from "../files/moved";
import { type DraftRecord, isPartName, mend, type PartEdit, ReplyDraft } from "../reply/draft";
import type { MemberRole, OpenWindowsDeps, ReplyWindow, SharedWindows, WindowAnswer, WindowChange, WindowLife, WindowMember, WindowRefusal } from "./api";
import { AS_WRITTEN, changesSince, editOf, hearers, insideOf, isWindowName, laidOut, load, type MemberNow, memberOf, newest, partText, type Raw, RECORD, type RecordLine, REPLY, roleIn, SAID, type SaidEntry, standing, VERSIONS, type VersionLine, viewOf, whoOf } from "./kept";

/** Where a window is kept: its life and its folder, ending in "/"; `kept`, the name it bore before where its folder is kept under that one. */
interface Where {
  life: WindowLife;
  folder: string;
  kept?: string;
}

/** The folders each life's windows are kept under, each ending in "/"; a turn's none where the run has no turn. */
interface Bases {
  turn?: string;
  scene: string;
  chat: string;
}

/** A window read as it stands now. */
interface Fresh {
  where: Where;
  raw: Raw;
  view: SharedWindowView;
}

/** The layout of `.prompts/window-kept.md`, filled in: what a window is laid out by where an agent is handed it. */
export type KeptLayout = (fields: JsonObject) => string | undefined;

const READS_ALL: SharedWindowView["members"] = { owner: "", writers: [], readers: ["*"] };

class Opened implements SharedWindows {
  readonly #d: OpenWindowsDeps;
  readonly #layout: (() => Promise<KeptLayout | undefined>) | undefined;
  readonly #where = new Map<string, Where>();
  /** Each window's members as this run last read them, for `role`. */
  readonly #members = new Map<string, SharedWindowView["members"]>();
  /** Each member as the name it stands for now: a name that moved, as the opener read the table, is the new one. */
  readonly #now: MemberNow;
  /** The names that moved, as the opener read the table: a window kept under a name it bore before is found by the one it bears now. */
  readonly #moves: Moves | undefined;
  /** Each folder's changes under way, one after another. */
  readonly #chains = new Map<string, Promise<unknown>>();
  #draft: ReplyDraft | undefined;
  #bases: Promise<Bases | undefined> | undefined;
  readonly #ready: Promise<void>;

  constructor(deps: OpenWindowsDeps, layout?: () => Promise<KeptLayout | undefined>) {
    this.#d = deps;
    this.#layout = layout;
    const moves = deps.moves;
    this.#moves = moves === undefined || moves.none ? undefined : moves;
    this.#now = moves === undefined || moves.none ? AS_WRITTEN : (who) => moves.member(who);
    this.#ready = this.#index();
  }

  #folders(): Promise<Bases | undefined> {
    this.#bases ??= this.#d.places().then(
      (places): Bases => ({ ...(this.#d.turn !== undefined ? { turn: `${this.#d.turn}windows/` } : {}), scene: `${places.session}windows/`, chat: places.windows ?? `${places.session}windows/` }),
      (error: unknown) => {
        this.#d.log.warn("The places of the shared windows could not be read; there are none this run.", { error: error instanceof Error ? error.message : String(error) });
        return undefined;
      },
    );
    return this.#bases;
  }

  /**
   * Every window the turn, the scene and the chat keep that this run does not know yet, read as the
   * line stands: where each is, and its members. One kept under a name it bore before is the window of
   * the name it bears now, where no folder stands under that name.
   */
  async #index(): Promise<void> {
    const bases = await this.#folders();
    if (bases === undefined) return;
    const { files, scope } = this.#d;
    const kept: { name: string; where: Where; members: SharedWindowView["members"] }[] = [];
    for (const base of new Set([bases.turn, bases.scene, bases.chat].filter((one): one is string => one !== undefined))) {
      const found = await files.find(scope, { by: "glob", pattern: `**/${RECORD}`, path: base, limit: Number.POSITIVE_INFINITY }).catch(() => undefined);
      if (found?.status !== "found") continue;
      for (const hit of found.hits) {
        if (!hit.path.startsWith(base)) continue;
        const under = hit.path.slice(base.length, -`/${RECORD}`.length);
        const name = this.#moves?.window(under) ?? under;
        if (!isWindowName(under) || this.#where.has(name)) continue;
        const folder = `${base}${under}/`;
        const raw = await standing(await load(files, scope, folder), this.#d.line);
        const view = viewOf(name, raw, [], undefined, this.#now);
        if (view === undefined) continue;
        if (name !== under) kept.push({ name, where: { life: view.life, folder, kept: under }, members: view.members });
        else {
          this.#where.set(name, { life: view.life, folder });
          this.#members.set(name, view.members);
        }
      }
    }
    for (const one of kept) {
      if (this.#where.has(one.name)) continue;
      this.#where.set(one.name, one.where);
      this.#members.set(one.name, one.members);
    }
  }

  /** The folder a window of `life` named `name` is kept in; none for a turn's where the run has no turn. */
  #folderOf(bases: Bases, life: WindowLife, name: string): string | undefined {
    const base = life === "turn" ? bases.turn : life === "scene" ? bases.scene : bases.chat;
    return base === undefined ? undefined : `${base}${name}/`;
  }

  /** Where a window is kept: as the run found it, else the first of the turn's, the scene's and the chat's folders that holds its making, under the name it bears now, and where none does, under each name it bore before. */
  async #locate(name: string): Promise<Where | undefined> {
    await this.#ready;
    const known = this.#where.get(name);
    if (known !== undefined) return known;
    const bases = await this.#folders();
    if (bases === undefined) return undefined;
    if (name === REPLY) return bases.turn === undefined ? undefined : { life: "turn", folder: `${bases.turn}${REPLY}/` };
    for (const under of [name, ...(this.#moves?.windowFormerly(name) ?? [])]) {
      for (const life of ["turn", "scene", "chat"] as const) {
        const folder = this.#folderOf(bases, life, under);
        if (folder === undefined) continue;
        const made = (await load(this.#d.files, this.#d.scope, folder)).records.find((record) => record.op === "made");
        if (made?.op === "made") return { life: made.life, folder, ...(under !== name ? { kept: under } : {}) };
      }
    }
    return undefined;
  }

  /** A window read as it stands now, with the windows inside it where `inside`; none where there is no such window on the line. */
  async #fresh(name: string, inside = false): Promise<Fresh | undefined> {
    if (name !== REPLY && !isWindowName(name)) return undefined;
    const where = await this.#locate(name);
    if (where === undefined) return undefined;
    const { files, scope, line } = this.#d;
    const raw = await load(files, scope, where.folder);
    const kept = await standing(raw, line);
    const reply = name === REPLY ? { turn: scope.turn ?? "", parts: this.#draft?.parts() ?? this.#d.draft ?? [] } : undefined;
    if (name === REPLY && reply?.parts.length === 0 && raw.records.length === 0 && raw.versions.length === 0 && this.#draft === undefined) return undefined;
    const view = viewOf(name, kept, inside ? await insideOf(files, scope, where.folder, where.kept ?? name, line) : [], reply, this.#now);
    if (view === undefined) return undefined;
    this.#where.set(name, where);
    this.#members.set(name, view.members);
    return { where, raw, view };
  }

  /** Runs a change of a folder after the changes of it before, the run's end waiting for it. */
  #serial<T>(folder: string, change: () => Promise<T>): Promise<T> {
    const run = (this.#chains.get(folder) ?? Promise.resolve()).then(change);
    this.#chains.set(
      folder,
      run.catch(() => undefined),
    );
    this.#d.track(run);
    return run;
  }

  /** Adds lines to a file of a window's folder; one that cannot be written is logged. */
  async #append(folder: string, file: string, lines: readonly object[]): Promise<void> {
    if (lines.length === 0) return;
    const path = `${folder}${file}`;
    const failed = "A change of a shared window could not be kept; it stands only while the run lasts.";
    const written = await this.#d.files.write(this.#d.scope, path, { op: "append", text: `${lines.map((line) => JSON.stringify(line)).join("\n")}\n` }, "harness").catch((error: unknown) => {
      this.#d.log.warn(failed, { path, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    });
    if (written !== undefined && written.status !== "written") this.#d.log.warn(failed, { path, status: written.status });
  }

  /** Writes the newest text of a turn's window's part (`parts/<nn>-<part>.md`): the file it is told by. */
  async #partFile(where: Where, part: string, order: number, text: string): Promise<string | undefined> {
    if (where.life !== "turn") return undefined;
    const path = `${where.folder}parts/${String(order).padStart(2, "0")}-${part}.md`;
    await this.#d.files.write(this.#d.scope, path, { op: "write", text }, "harness").catch((error: unknown) => void this.#d.log.warn("A part of a shared window could not be written to the turn's folder.", { path, error: error instanceof Error ? error.message : String(error) }));
    return path;
  }

  #tell(by: AgentRef, event: Omit<Extract<TraceEvent, { kind: "window_changed" }>, "kind">): void {
    this.#d.trace.event(by, undefined, { kind: "window_changed", ...event });
  }

  /** What each line of a change carries: when, and the turn it was written in. */
  #stamp(): { at: number; turn?: string } {
    return { at: this.#d.trace.clock.now(), ...(this.#d.scope.turn !== undefined ? { turn: this.#d.scope.turn } : {}) };
  }

  async make(by: AgentRef, name: string, made: { life: WindowLife; members?: WindowMember[]; parts?: { name: string; text: string }[] }): Promise<WindowAnswer> {
    if (name === REPLY || (await this.#fresh(name)) !== undefined) return { refused: "exists", window: name };
    const bases = isWindowName(name) ? await this.#folders() : undefined;
    const folder = bases === undefined ? undefined : this.#folderOf(bases, made.life, name);
    if (folder === undefined) return { refused: "no_window", window: name };
    const bad = (made.parts ?? []).find((part, at, all) => !isPartName(part.name) || all.findIndex((other) => other.name === part.name) !== at);
    if (bad !== undefined) return { refused: "no_part", window: name, part: bad.name };
    return this.#serial(folder, async () => {
      const raw = await load(this.#d.files, this.#d.scope, folder);
      let n = newest(raw);
      const stamp = this.#stamp();
      const owner = memberOf(by);
      const given = (made.members ?? []).filter((member) => member.who !== owner && member.as !== "owner");
      const writers = [...new Set(given.filter((member) => member.as === "writer").map((member) => member.who))];
      const readers = [...new Set(given.filter((member) => member.as === "reader" && !writers.includes(member.who)).map((member) => member.who))];
      const records: RecordLine[] = [{ n: ++n, ...stamp, op: "made", by: whoOf(by), life: made.life, owner, writers, readers }];
      const versions: VersionLine[] = [];
      for (const [at, part] of (made.parts ?? []).entries()) {
        records.push({ n: ++n, ...stamp, op: "part", part: part.name, order: at + 1 });
        versions.push({ n: ++n, ...stamp, by: whoOf(by), part: part.name, version: 1, text: part.text });
      }
      await this.#append(folder, RECORD, records);
      await this.#append(folder, VERSIONS, versions);
      const where: Where = { life: made.life, folder };
      for (const [at, part] of (made.parts ?? []).entries()) await this.#partFile(where, part.name, at + 1, part.text);
      this.#where.set(name, where);
      this.#tell(by, { window: name, life: made.life, op: "made", members: { added: [{ who: owner, as: "owner" }, ...writers.map((who) => ({ who, as: "writer" as const })), ...readers.map((who) => ({ who, as: "reader" as const }))] } });
      return this.#answer(name);
    });
  }

  /** The window as it stands now, for an answer. */
  async #answer(name: string): Promise<WindowAnswer> {
    const fresh = await this.#fresh(name, true);
    return fresh === undefined ? { refused: "no_window", window: name } : { ok: fresh.view };
  }

  async read(by: AgentRef, name: string): Promise<WindowAnswer> {
    const fresh = await this.#fresh(name, true);
    if (fresh === undefined) return { refused: "no_window", window: name };
    return roleIn(fresh.view.members, by, this.#now) === undefined ? { refused: "not_member", window: name } : { ok: fresh.view };
  }

  async text(reader: AgentRef, name: string, part?: string): Promise<string | undefined> {
    const fresh = await this.#fresh(name, part === undefined);
    const role = fresh === undefined ? undefined : roleIn(fresh.view.members, reader, this.#now);
    if (fresh === undefined || role === undefined || (part !== undefined && partText(fresh.view, part) === undefined)) return undefined;
    return laidOut(fresh.view, role, await this.#layout?.(), part).text;
  }

  /** Whether `by` may write `part` as the window stands: refused where it is no writer, or the part is locked and it is not the owner, or the owner gives no reason; else whether it is an amendment. */
  #may(view: SharedWindowView, by: AgentRef, part: string, reason: string | undefined): { refused: WindowRefusal; owner?: string } | { amends: boolean } {
    const role = roleIn(view.members, by, this.#now);
    if (role === undefined) return { refused: "not_member" };
    if (role === "reader") return { refused: "not_writer" };
    const locked = view.lock !== null || view.parts.some((one) => one.name === part && one.lock !== undefined);
    if (!locked) return { amends: false };
    if (role !== "owner") return { refused: "locked", owner: view.members.owner };
    return reason === undefined || reason.trim() === "" ? { refused: "no_reason" } : { amends: true };
  }

  async write(by: AgentRef, name: string, part: string, change: PartEdit, reason?: string): Promise<WindowAnswer> {
    if (!isPartName(part)) return { refused: "no_part", window: name, part };
    if (name === REPLY) return this.#writeReply(by, part, change, reason);
    const where = await this.#locate(name);
    if (where === undefined) return { refused: "no_window", window: name };
    return this.#serial(where.folder, async () => {
      const fresh = await this.#fresh(name);
      if (fresh === undefined) return { refused: "no_window", window: name };
      const may = this.#may(fresh.view, by, part, reason);
      if ("refused" in may) return { refused: may.refused, window: name, part, ...(may.owner !== undefined ? { owner: may.owner } : {}) };
      const had = fresh.view.parts.find((one) => one.name === part);
      if (had === undefined && !("text" in change)) return { refused: "no_part", window: name, part };
      const mended = mend(partText(fresh.view, part) ?? "", change);
      if (!mended.ok) return { refused: mended.why, window: name, part, ...(mended.times !== undefined ? { times: mended.times } : {}) };
      let n = newest(fresh.raw);
      const stamp = this.#stamp();
      const order = had?.order ?? Math.max(0, ...fresh.view.parts.map((one) => one.order)) + 1;
      const version = (had?.versions.length ?? 0) + 1;
      if (had === undefined) await this.#append(where.folder, RECORD, [{ n: ++n, ...stamp, op: "part", part, order } satisfies RecordLine]);
      await this.#append(where.folder, VERSIONS, [{ n: ++n, ...stamp, by: whoOf(by), part, version, ...editOf(change), ...(may.amends ? { reason: reason ?? "" } : {}) } satisfies VersionLine]);
      const file = await this.#partFile(where, part, order, mended.text);
      this.#tell(by, { window: name, life: where.life, op: may.amends ? "amended" : "text" in change ? "wrote" : "edited", part, version, ...(may.amends ? { reason: reason ?? "" } : {}), length: mended.text.length, ...(file !== undefined ? { file } : {}) });
      return this.#answer(name);
    });
  }

  /** A part of the reply written or mended through its window: by the draft, as `reply_edit` mends it, the writer shown it at its next call. */
  async #writeReply(by: AgentRef, part: string, change: PartEdit, reason: string | undefined): Promise<WindowAnswer> {
    const draft = this.reply();
    const fresh = await this.#fresh(REPLY);
    const view = fresh?.view ?? viewOf(REPLY, { records: [], versions: [], said: [] }, [], { turn: this.#d.scope.turn ?? "", parts: draft.parts() }, this.#now);
    if (view === undefined) return { refused: "no_window", window: REPLY };
    const may = this.#may(view, by, part, reason);
    if ("refused" in may) return { refused: may.refused, window: REPLY, part, ...(may.owner !== undefined ? { owner: may.owner } : {}) };
    const amends = may.amends ? reason : undefined;
    const had = draft.part(part);
    if (had === undefined && !("text" in change)) return { refused: "no_part", window: REPLY, part };
    const version = (view.parts.find((one) => one.name === part)?.versions.length ?? 0) + 1;
    let written = had;
    if (had === undefined && "text" in change) written = draft.write(part, change.text, by, amends).part;
    else {
      const edited = draft.edit(part, change, by, amends);
      if (!edited.ok) return { refused: edited.why, window: REPLY, part, ...(edited.times !== undefined ? { times: edited.times } : {}) };
      written = edited.part;
    }
    const where = await this.#locate(REPLY);
    if (where !== undefined) await this.#serial(where.folder, async () => undefined);
    const file = written === undefined ? undefined : draft.file(written);
    this.#tell(by, { window: REPLY, life: "turn", op: amends !== undefined ? "amended" : "text" in change ? "wrote" : "edited", part, version, ...(amends !== undefined ? { reason: amends } : {}), length: written?.text.length ?? 0, ...(file !== undefined ? { file } : {}) });
    return this.#answer(REPLY);
  }

  async lock(by: AgentRef, name: string, part?: string): Promise<WindowAnswer> {
    const where = await this.#locate(name);
    if (where === undefined) return { refused: "no_window", window: name };
    return this.#serial(where.folder, async () => {
      const fresh = await this.#fresh(name);
      if (fresh === undefined) return { refused: "no_window", window: name };
      if (roleIn(fresh.view.members, by, this.#now) !== "owner") return { refused: "not_owner", window: name, owner: fresh.view.members.owner };
      if (part !== undefined && !fresh.view.parts.some((one) => one.name === part)) return { refused: "no_part", window: name, part };
      await this.#append(where.folder, RECORD, [{ n: newest(fresh.raw) + 1, ...this.#stamp(), op: "locked", by: whoOf(by), ...(part !== undefined ? { part } : {}) } satisfies RecordLine]);
      this.#tell(by, { window: name, life: where.life, op: "locked", ...(part !== undefined ? { part } : {}) });
      return this.#answer(name);
    });
  }

  async members(by: AgentRef, name: string, change: { add?: WindowMember[]; remove?: string[] }): Promise<WindowAnswer> {
    const where = await this.#locate(name);
    if (where === undefined) return { refused: "no_window", window: name };
    return this.#serial(where.folder, async () => {
      const fresh = await this.#fresh(name);
      if (fresh === undefined) return { refused: "no_window", window: name };
      const { owner } = fresh.view.members;
      if (roleIn(fresh.view.members, by, this.#now) !== "owner") return { refused: "not_owner", window: name, owner };
      // The owner stays, by whichever name it is named: one written by a name that moved is the new one's.
      const isOwner = (who: string): boolean => who === owner || this.#now(who) === this.#now(owner);
      if ((change.remove ?? []).some(isOwner) || (change.add ?? []).some((member) => member.as === "owner" || isOwner(member.who))) return { refused: "owner_stays", window: name, owner };
      const add = change.add ?? [];
      const remove = change.remove ?? [];
      if (add.length === 0 && remove.length === 0) return { ok: fresh.view };
      await this.#append(where.folder, RECORD, [{ n: newest(fresh.raw) + 1, ...this.#stamp(), op: "members", by: whoOf(by), ...(add.length > 0 ? { add } : {}), ...(remove.length > 0 ? { remove } : {}) } satisfies RecordLine]);
      this.#tell(by, { window: name, life: where.life, op: "members", members: { ...(add.length > 0 ? { added: add.map((member) => ({ who: member.who, as: member.as })) } : {}), ...(remove.length > 0 ? { removed: remove } : {}) } });
      return this.#answer(name);
    });
  }

  async say(by: AgentRef | { owner: true }, name: string, text: string): Promise<{ hear: string[] } | WindowAnswer> {
    const where = await this.#locate(name);
    if (where === undefined) return { refused: "no_window", window: name };
    return this.#serial(where.folder, async () => {
      const fresh = await this.#fresh(name);
      if (fresh === undefined) return { refused: "no_window", window: name };
      const owner = "owner" in by;
      if (!owner && roleIn(fresh.view.members, by, this.#now) === undefined) return { refused: "not_member", window: name };
      await this.#append(where.folder, SAID, [{ n: newest(fresh.raw) + 1, ...this.#stamp(), from: owner ? "owner" : whoOf(by), text } satisfies SaidEntry]);
      // The user's words are told by `LiveApi.tell`, on a record of the host's word.
      if (!owner) this.#tell(by, { window: name, life: where.life, op: "said", length: text.length });
      return { hear: hearers(fresh.view.members, owner ? undefined : by.key, this.#now) };
    });
  }

  async writes(agent: AgentRef): Promise<string[]> {
    await this.#ready;
    // Windows another run made since this one opened them are found first.
    await this.#index();
    const out: string[] = [];
    for (const name of [...this.#where.keys()]) {
      const fresh = await this.#fresh(name);
      const role = fresh === undefined ? undefined : roleIn(fresh.view.members, agent, this.#now);
      if (role === "owner" || role === "writer") out.push(name);
    }
    return out;
  }

  role(agent: AgentRef, name: string): MemberRole | undefined {
    const members = this.#members.get(name) ?? (name === REPLY && this.#d.turn !== undefined ? READS_ALL : undefined);
    return members === undefined ? undefined : roleIn(members, agent, this.#now);
  }

  async since(name: string, seen: number): Promise<WindowChange[]> {
    const where = await this.#locate(name);
    if (where === undefined) return [];
    await this.#chains.get(where.folder);
    return changesSince(name, await standing(await load(this.#d.files, this.#d.scope, where.folder), this.#d.line), seen);
  }

  reply(): ReplyWindow {
    const turn = this.#d.turn;
    this.#draft ??= new ReplyDraft({ files: this.#d.files, scope: this.#d.scope, turn, log: this.#d.log, track: this.#d.track, ...(turn !== undefined ? { window: this.#replyRecord(`${turn}windows/${REPLY}/`) } : {}) }, this.#d.draft ?? []);
    return this.#draft;
  }

  /** The reply window's record: its making, once a turn, and each version of a part the draft tells it of, after the changes before it. */
  #replyRecord(folder: string): DraftRecord {
    return {
      made: (owner, writers) =>
        void this.#serial(folder, async () => {
          const raw = await load(this.#d.files, this.#d.scope, folder);
          if (raw.records.some((record) => record.op === "made")) return;
          const members = { owner: memberOf(owner), writers: [...new Set(writers)], readers: ["*"] };
          await this.#append(folder, RECORD, [{ n: newest(raw) + 1, ...this.#stamp(), op: "made", by: whoOf(owner), life: "turn", ...members } satisfies RecordLine]);
          this.#members.set(REPLY, members);
          this.#where.set(REPLY, { life: "turn", folder });
        }),
      changed: (part, change, by, first, reason) => {
        const stamp = this.#stamp();
        void this.#serial(folder, async () => {
          const raw = await load(this.#d.files, this.#d.scope, folder);
          let n = newest(raw);
          if (first) await this.#append(folder, RECORD, [{ n: ++n, ...stamp, op: "part", part: part.name, order: part.order } satisfies RecordLine]);
          const version = raw.versions.filter((line) => line.part === part.name).length + 1;
          await this.#append(folder, VERSIONS, [{ n: ++n, ...stamp, ...(by !== undefined ? { by: whoOf(by) } : {}), part: part.name, version, ...editOf(change), ...(reason !== undefined ? { reason } : {}) } satisfies VersionLine]);
        });
      },
    };
  }
}

/**
 * The shared windows of a run with each window a call names by a name that moved read as the new one,
 * where the host's table moves that name to a name (`FilesPort.moved`, `4.01-definitions.md` section 7);
 * an entry that moves a name or a pattern to a pattern is read in patterns alone, never in a call. The
 * table is read before the windows are opened, so each call, `role` among them, reads it as it stands.
 */
class Moving implements SharedWindows {
  readonly #inner: SharedWindows;
  readonly #moves: Moves;

  constructor(inner: SharedWindows, moves: Moves) {
    this.#inner = inner;
    this.#moves = moves;
  }

  make(by: AgentRef, name: string, made: { life: WindowLife; members?: WindowMember[]; parts?: { name: string; text: string }[] }): Promise<WindowAnswer> {
    return this.#inner.make(by, this.#moves.window(name), made);
  }

  read(by: AgentRef, name: string): Promise<WindowAnswer> {
    return this.#inner.read(by, this.#moves.window(name));
  }

  text(reader: AgentRef, name: string, part?: string): Promise<string | undefined> {
    return this.#inner.text(reader, this.#moves.window(name), part);
  }

  write(by: AgentRef, name: string, part: string, change: PartEdit, reason?: string): Promise<WindowAnswer> {
    return this.#inner.write(by, this.#moves.window(name), part, change, reason);
  }

  lock(by: AgentRef, name: string, part?: string): Promise<WindowAnswer> {
    return this.#inner.lock(by, this.#moves.window(name), part);
  }

  members(by: AgentRef, name: string, change: { add?: WindowMember[]; remove?: string[] }): Promise<WindowAnswer> {
    return this.#inner.members(by, this.#moves.window(name), change);
  }

  say(by: AgentRef | { owner: true }, name: string, text: string): Promise<{ hear: string[] } | WindowAnswer> {
    return this.#inner.say(by, this.#moves.window(name), text);
  }

  role(agent: AgentRef, name: string): MemberRole | undefined {
    return this.#inner.role(agent, this.#moves.window(name));
  }

  writes(agent: AgentRef): Promise<string[]> {
    return this.#inner.writes(agent);
  }

  since(name: string, seen: number): Promise<WindowChange[]> {
    return this.#inner.since(this.#moves.window(name), seen);
  }

  reply(): ReplyWindow {
    return this.#inner.reply();
  }
}

/**
 * The shared windows a run reaches: those of its turn, its scene and its chat, and the turn's reply
 * as the window `reply`. `deps.turn` is the turn's folder (`Places.turn`, ending in "/"), none for a
 * run of no turn; `deps.draft`, the draft's parts a turn gone on with read back (`readDraft`), each
 * with what the draft kept of it. `layout`: the layout of `.prompts/window-kept.md`, what `text` lays
 * a window out by; without it, its parts and its conversation one after another, plain. With
 * `deps.moves`, the names that moved as the opener read them, a call that names a window by an old
 * name is read as the new.
 */
export function openWindows(deps: OpenWindowsDeps, layout?: () => Promise<KeptLayout | undefined>): SharedWindows {
  const opened = new Opened(deps, layout);
  return deps.moves === undefined || deps.moves.none ? opened : new Moving(opened, deps.moves);
}

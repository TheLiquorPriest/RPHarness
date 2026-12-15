// A shared window read whole by a host (`Harness.windows.read`), outside any run: its files as the
// line of the scope's turn stands (a turn's window: that turn's own, in its folder; a scene's or the
// chat's at the chat's head where the scope names no turn), every version of each part whole. A read
// changes nothing. The reply's window holds the turn's draft: its parts as its versions keep them, or,
// for a draft written before its versions were kept, as the draft's folder holds them. A window the
// host names by a name that moved is read as the new one, its members by the names they stand for
// now, as the host's table gives them at the read (`FilesPort.moved`); where no folder stands under
// the name it bears now, it is the one kept under a name it bore before, where one stands.
import type { Scope, SharedWindowView } from "../contract/index";
import { readMoves } from "../files/moved";
import { readDraft } from "../reply/draft";
import { readShared } from "./shared";
import { check, WindowError } from "./storage";
import type { WindowReaderDeps } from "./api";
import { AS_WRITTEN, insideOf, isCarryableTurnWindow, isWindowName, load, REPLY, standing, viewOf } from "./kept";

export function windowReader(deps: WindowReaderDeps): (scope: Scope, name: string) => Promise<SharedWindowView | undefined> {
  if (deps.stock) {
    const stock = deps.stock;
    const legacy = windowReader({ ...deps, stock: undefined });
    return async (scope, name) => {
      try {
        const s = stock.scope(scope);
        check(s.user === scope.user && s.chat === scope.chat && s.session === scope.session &&
          s.turn === scope.turn && s.path.turn === scope.turn, "forbidden");
        return await readShared(stock.options, s, name, (_, canonical) => legacy(scope, canonical));
      } catch (e) {
        if (e instanceof WindowError) return;
        throw e;
      }
    };
  }
  return async (scope, asked) => {
    const moves = await readMoves(deps.files, scope);
    const name = moves.window(asked);
    if (!isWindowName(name)) return undefined;
    const now = moves.none ? AS_WRITTEN : (who: string) => moves.member(who);
    const places = await deps.places(scope);
    const line = deps.line(scope);
    for (const under of [name, ...moves.windowFormerly(name)]) {
      const folders = [places.turn !== undefined ? `${places.turn}windows/${under}/` : undefined, `${places.session}windows/${under}/`, places.windows !== undefined ? `${places.windows}${under}/` : undefined];
      for (const [at, folder] of folders.entries()) {
        if (folder === undefined) continue;
        const raw = await load(deps.files, scope, folder);
        const reply = name === REPLY && at === 0 && places.turn !== undefined ? { turn: scope.turn ?? "", parts: await readDraft(deps.files, scope, places.turn) } : undefined;
        if (raw.records.length === 0 && raw.versions.length === 0 && (reply === undefined || reply.parts.length === 0)) continue;
        const view = viewOf(name, await standing(raw, line), await insideOf(deps.files, scope, folder, under, line), reply, now);
        if (view !== undefined) return view;
      }
    }
    if (isCarryableTurnWindow(name) && deps.earlierTurns !== undefined) {
      for (const prev of await deps.earlierTurns(scope)) {
        for (const under of [name, ...moves.windowFormerly(name)]) {
          const folder = `${prev.folder}windows/${under}/`;
          const raw = await load(deps.files, prev.scope, folder);
          if (raw.records.length === 0 && raw.versions.length === 0) continue;
          const view = viewOf(name, await standing(raw, line), await insideOf(deps.files, prev.scope, folder, under, line), undefined, now);
          if (view !== undefined) return view;
        }
      }
    }
    return undefined;
  };
}

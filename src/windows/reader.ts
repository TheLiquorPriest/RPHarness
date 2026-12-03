// A shared window read whole by a host (`Harness.windows.read`), outside any run: its files as the
// line of the scope's turn stands (a turn's window: that turn's own, in its folder; a scene's or the
// chat's at the chat's head where the scope names no turn), every version of each part whole. A read
// changes nothing. The reply's window holds the turn's draft: its parts as its versions keep them, or,
// for a draft written before its versions were kept, as the draft's folder holds them.
import type { Scope, SharedWindowView } from "../contract/index";
import { readDraft } from "../reply/draft";
import type { WindowReaderDeps } from "./api";
import { insideOf, isWindowName, load, REPLY, standing, viewOf } from "./kept";

export function windowReader(deps: WindowReaderDeps): (scope: Scope, name: string) => Promise<SharedWindowView | undefined> {
  return async (scope, name) => {
    if (!isWindowName(name)) return undefined;
    const places = await deps.places(scope);
    const line = deps.line(scope);
    const folders = [places.turn !== undefined ? `${places.turn}windows/${name}/` : undefined, `${places.session}windows/${name}/`, places.windows !== undefined ? `${places.windows}${name}/` : undefined];
    for (const [at, folder] of folders.entries()) {
      if (folder === undefined) continue;
      const raw = await load(deps.files, scope, folder);
      const reply = name === REPLY && at === 0 && places.turn !== undefined ? { turn: scope.turn ?? "", parts: await readDraft(deps.files, scope, places.turn) } : undefined;
      if (raw.records.length === 0 && raw.versions.length === 0 && (reply === undefined || reply.parts.length === 0)) continue;
      const view = viewOf(name, await standing(raw, line), await insideOf(deps.files, scope, folder, name, line), reply);
      if (view !== undefined) return view;
    }
    return undefined;
  };
}

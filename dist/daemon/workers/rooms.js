// PLAN §§3–4. Chord's owner endpoint views private rooms as lead. Actor
// tools use the same Pi room engine with their own conversation identity.
import { canonicalRoom, seatId } from "../../multiplex/adapter/ids.js";
import { Cell } from "./supervisor.js";
import { emptyRoom, Rooms, visibleRoom } from "../../core/index.js";
// Subscribe before the initial read and coalesce commits while it runs.
export function followMultiplex({ harness, mux }, self) {
    return self.follow(async (observer, ctx) => {
        let stopped = false, dirty = false, refreshing = true;
        let cell;
        async function refresh() {
            if (refreshing || stopped)
                return;
            refreshing = true;
            try {
                while (dirty && !stopped) {
                    dirty = false;
                    const value = await mux.summary(ctx);
                    if (!stopped)
                        cell.set(value);
                }
            }
            catch (error) {
                if (!stopped)
                    observer.end({ kind: "failed", error });
            }
            finally {
                refreshing = false;
            }
        }
        const changes = harness.observeCommits({
            advance({ changes }) {
                if (!changes.some(c => c.type === "document" &&
                    (c.record.kind.startsWith("mux.") || c.record.kind === "rph.artifact.amendment")))
                    return;
                dirty = true;
                queueMicrotask(() => void refresh());
            },
            end() { stopped = true; },
        });
        try {
            cell = new Cell(await mux.summary(ctx));
            const inner = await cell.follow(observer);
            refreshing = false;
            if (dirty)
                void refresh();
            return { value: inner.value, detach() { stopped = true; changes.detach(); inner.detach(); } };
        }
        catch (error) {
            changes.detach();
            throw error;
        }
    });
}
export function createRoom({ harness, rooms, rootActorId }, id, self) {
    const index = self.follow((observer, ctx) => harness.observeDoc(Rooms, observer, ctx));
    const room = self.derive([index], ([all]) => {
        const found = all.byId["room:" + id];
        return found && visibleRoom(found, seatId(rootActorId)) ? canonicalRoom(found) : emptyRoom(id);
    });
    return {
        room,
        postMessage: ({ actorId, text, to, wake = false, delivery, stage, urgent }, ctx) => rooms.say(actorId, { room: id, text, to: to ?? "*", wake, delivery, stage, urgent }, ctx),
        listMessages: ({ before, limit, actorId }, ctx) => rooms.messages(id, actorId ?? rootActorId, ctx, before, limit),
        updatePart: ({ part, text, revision, actorId }, ctx) => rooms.updatePart(id, actorId ?? rootActorId, part, text, revision, ctx),
        addMember: ({ actorId, partitionKey }, ctx) => rooms.addMember(id, actorId, ctx, partitionKey !== undefined ? { partitionKey } : undefined),
        removeMember: ({ actorId }, ctx) => rooms.removeMember(id, actorId, ctx),
    };
}
//# sourceMappingURL=rooms.js.map
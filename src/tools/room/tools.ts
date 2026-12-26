// PLAN §§3–4 W4. Pi Durable carries room sleeps and wakes unchanged.
// The host resolves the acting identity. W3 owns membership checks,
// attachment delivery, the inbox and the canonical RoomSpeechSignal.
import type { Context } from "@earendil-works/chord/context";
import { defineTool, type ToolExecutionApi, type ToolPark } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { canonicalizeActorId } from "../../multiplex/adapter/ids.ts";
import { clearWaitEdge } from "../../core/rooms/wait-graph.ts";
import type { RoomListenArgs, RoomListenResult, RoomMessage, RoomSummary } from "rp-harness/contracts";
import { failure, guidanceText, result } from "../files/guidance-text.ts";

const attachment = obj({ name: str(), text: opt(str()), required: opt(bool()), unreached: opt(bool()), outline: opt(str()) });
const say = obj({ room: opt(str()), to: union([str(), arr(str())]), text: str(), attach: opt(arr(attachment)),
  wake: opt(bool()), urgent: opt(bool()) });
const listen = obj({ room: opt(str()), from: opt(union([str(), arr(str())])), until: opt(int()), wakeOnQuiescence: opt(bool()) });
const windowWrite = obj({
  window: str(),
  part: str(),
  text: opt(str()),
  old: opt(str()),
  new: opt(str()),
  all: opt(bool()),
  revision: opt(int()),
  reason: opt(str()),
});
export interface RoomMakeArgs {
  name: string;
  life?: string;
  members?: readonly { who: string; as?: string }[];
  parts?: readonly { name: string; text: string }[];
  weighty?: boolean;
}
export interface RoomMembersArgs {
  name: string;
  add?: readonly { who: string; as?: string }[];
  remove?: readonly string[];
}
export interface RoomRouter {
  actorId(api: ToolExecutionApi, ctx: Context): Promise<string | undefined>;
  say(actorId: string, args: Static<typeof say>, ctx: Context): Promise<RoomMessage>;
  listen(args: RoomListenArgs, api: ToolExecutionApi, ctx: Context): Promise<ToolPark | RoomListenResult | undefined>;
  cancel?(args: Static<typeof listen>, api: ToolExecutionApi, ctx: Context): Promise<void>;
  makeRoom?(actorId: string, args: RoomMakeArgs, ctx: Context): Promise<RoomSummary>;
  changeMembers?(actorId: string, args: RoomMembersArgs, ctx: Context): Promise<RoomSummary>;
  writePart?(actorId: string, args: Static<typeof windowWrite>, ctx: Context): Promise<{ window: string; part: string; revision: number }>;
  listRooms?(actorId: string, ctx: Context): Promise<RoomSummary[]>;
  readRoom?(actorId: string, name: string, ctx: Context): Promise<RoomSummary | null>;
}
export function createRoomTools(router: RoomRouter, text = guidanceText()) {
  const sayTool = defineTool({ name: "say", description: text.tool("say"), parameters: say, callers: ["model"],
    structuredOutputSchema: {},
    async execute(args, api, ctx) {
      const actor = await router.actorId(api, ctx);
      const to = Array.isArray(args.to) ? args.to.map(canonicalizeActorId) : canonicalizeActorId(args.to);
      if (to === "*" && args.to !== "*") return failure("invalid_recipient");
      return actor ? result(await router.say(canonicalizeActorId(actor), { ...args, to }, ctx)) : failure("actor_missing");
    } });
  const listenTool = defineTool({ name: "listen", description: text.tool("listen"), parameters: listen, callers: ["model"],
    replay: "safe", structuredOutputSchema: {},
    async execute(args, api, ctx) {
      const from = typeof args.from === "string" ? canonicalizeActorId(args.from) : args.from?.map(canonicalizeActorId);
      const received = await router.listen({ ...args, from }, api, ctx);
      if (!received) return result({ status: "expired" });
      return "kind" in received ? received : result(received);
    },
    async cancel(args, api, ctx) {
      const actor = await router.actorId(api, ctx);
      if (actor) await api.commit(tx => clearWaitEdge(tx, "actor:" + canonicalizeActorId(actor), "wait:" + api.taskId), ctx);
      const from = typeof args.from === "string" ? canonicalizeActorId(args.from) : args.from?.map(canonicalizeActorId);
      await router.cancel?.({ ...args, from }, api, ctx);
    } });
  const writeTool = router.writePart
    ? [defineTool({ name: "window_write", description: text.tool("window_write"), parameters: windowWrite,
        callers: ["model"], structuredOutputSchema: {},
        async execute(args, api, ctx) {
          const actor = await router.actorId(api, ctx);
          if (!actor) return failure("actor_missing");
          try {
            return result(await router.writePart!(actor, args, ctx));
          } catch (error) {
            return failure(error instanceof Error ? error.message : String(error));
          }
        } })]
    : [];
  return [sayTool, listenTool, ...writeTool];
}

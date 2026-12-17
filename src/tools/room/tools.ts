// PLAN §§3–4 W4. Pi Durable carries room sleeps and wakes unchanged.
// The host resolves the acting identity. W3 owns membership checks,
// attachment delivery, the inbox and the canonical RoomSpeechSignal.
import type { Context } from "@earendil-works/chord/context";
import { defineTool, type ToolExecutionApi, type ToolPark } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str, union, type Static } from "@earendil-works/pi-schema";
import type { RoomMessage } from "rp-harness/contracts";
import { failure, guidanceText, result } from "../files/guidance-text.ts";

const attachment = obj({ name: str(), text: opt(str()), required: opt(bool()), unreached: opt(bool()), outline: opt(str()) });
const say = obj({ room: opt(str()), to: union([str(), arr(str())]), text: str(), attach: opt(arr(attachment)),
  wake: opt(bool()), urgent: opt(bool()) });
const listen = obj({ room: opt(str()), from: opt(str()), until: opt(int()) });
export interface RoomRouter {
  actorId(api: ToolExecutionApi, ctx: Context): Promise<string | undefined>;
  say(actorId: string, args: Static<typeof say>, ctx: Context): Promise<RoomMessage>;
  listen(args: Static<typeof listen>, api: ToolExecutionApi, ctx: Context): Promise<ToolPark | RoomMessage | undefined>;
  cancel?(args: Static<typeof listen>, api: ToolExecutionApi, ctx: Context): Promise<void>;
}
export function createRoomTools(router: RoomRouter, text = guidanceText()) {
  return [
    defineTool({ name: "say", description: text.tool("say"), parameters: say, callers: ["model"],
      structuredOutputSchema: {},
      async execute(args, api, ctx) {
        const actor = await router.actorId(api, ctx);
        return actor ? result(await router.say(actor, args, ctx)) : failure("actor_missing");
      } }),
    defineTool({ name: "listen", description: text.tool("listen"), parameters: listen, callers: ["model"],
      replay: "safe", structuredOutputSchema: {},
      async execute(args, api, ctx) {
        const received = await router.listen(args, api, ctx);
        if (!received) return result({ status: "expired" });
        return "kind" in received ? received : result(received);
      },
      async cancel(args, api, ctx) {
        if (router.cancel) await router.cancel(args, api, ctx);
        else await router.listen({ ...args, until: api.now() }, api, ctx);
      } }),
  ];
}

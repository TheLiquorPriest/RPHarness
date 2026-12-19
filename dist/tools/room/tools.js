import { defineTool } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str, union } from "@earendil-works/pi-schema";
import { failure, guidanceText, result } from "../files/guidance-text.js";
const attachment = obj({ name: str(), text: opt(str()), required: opt(bool()), unreached: opt(bool()), outline: opt(str()) });
const say = obj({ room: opt(str()), to: union([str(), arr(str())]), text: str(), attach: opt(arr(attachment)),
    wake: opt(bool()), urgent: opt(bool()) });
const listen = obj({ room: opt(str()), from: opt(str()), until: opt(int()) });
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
export function createRoomTools(router, text = guidanceText()) {
    const sayTool = defineTool({ name: "say", description: text.tool("say"), parameters: say, callers: ["model"],
        structuredOutputSchema: {},
        async execute(args, api, ctx) {
            const actor = await router.actorId(api, ctx);
            return actor ? result(await router.say(actor, args, ctx)) : failure("actor_missing");
        } });
    const listenTool = defineTool({ name: "listen", description: text.tool("listen"), parameters: listen, callers: ["model"],
        replay: "safe", structuredOutputSchema: {},
        async execute(args, api, ctx) {
            const received = await router.listen(args, api, ctx);
            if (!received)
                return result({ status: "expired" });
            return "kind" in received ? received : result(received);
        },
        async cancel(args, api, ctx) {
            if (router.cancel)
                await router.cancel(args, api, ctx);
            else
                await router.listen({ ...args, until: api.now() }, api, ctx);
        } });
    const writeTool = router.writePart
        ? [defineTool({ name: "window_write", description: text.tool("window_write"), parameters: windowWrite,
                callers: ["model"], structuredOutputSchema: {},
                async execute(args, api, ctx) {
                    const actor = await router.actorId(api, ctx);
                    if (!actor)
                        return failure("actor_missing");
                    try {
                        return result(await router.writePart(actor, args, ctx));
                    }
                    catch (error) {
                        return failure(error instanceof Error ? error.message : String(error));
                    }
                } })]
        : [];
    return [sayTool, listenTool, ...writeTool];
}
//# sourceMappingURL=tools.js.map
// CONTRACT-SPEC §2.2. Pi Durable owns the SeatTurnSignal sleep across
// restarts. A reply claims one turn in its channel, even before the sleeper runs.
import { defineDocFamily, defineTask } from "@earendil-works/pi-durable";
import { SeatTurnSignal, updateSeatStatus } from "pi-multiplex";
const Turns = defineDocFamily({
    scope: "session", kind: "rph.seat.turns", family: true, version: 1,
    initial: () => ({ pending: [] }), checkpointWhen: () => true,
});
const complete = { status: "terminal", outcome: { status: "completed", result: null } };
export const seatTurnKind = "rph.seat.turn";
export const SeatTurnTask = defineTask({
    name: seatTurnKind, version: 1, initial: () => ({ phase: "start" }),
    phases: {
        async start({ input: { seatId, key, answer } }, runtime, ctx) {
            await runtime.commit(async (tx) => {
                if (!answer)
                    return { status: "sleeping", signals: [SeatTurnSignal.key(key)], checkpoint: { phase: "receive" } };
                // Mailbox advancement can already have made table writes. Signal in
                // this durable continuation, where the task read precedes all writes.
                const sent = await tx.signal(answer.taskId, SeatTurnSignal, key, { seatId, value: answer.value });
                if (sent !== "delivered" && sent !== "closed")
                    throw new Error("seat_turn_" + sent);
                return complete;
            }, ctx);
        },
        async receive({ input }, runtime, ctx) {
            const reply = await runtime.readSignal(SeatTurnSignal, input.key, ctx);
            if (reply?.kind !== "value" || reply.value.seatId !== input.seatId)
                throw new Error("seat_turn_mismatch");
            await runtime.commit(() => reply.value.value === null
                ? { status: "terminal", outcome: { status: "aborted" } } : complete, ctx);
        },
    },
    async abort(_, runtime, ctx) {
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
});
export function seatTurns(sessionId, conversationId) {
    const options = { conversationId, ownership: { kind: "conversation" }, background: true };
    async function park(tx, channelId, turn) {
        const seatId = turn.checkpoint.targetSeatId;
        const key = turn.signals[0].key;
        const taskId = await tx.createTask(SeatTurnTask, { seatId, key }, options);
        (await tx.doc(Turns, sessionId, null)).pending.push({ channelId, seatId, key, taskId });
    }
    async function finish(tx, target, channel, value = null) {
        const turns = await tx.doc(Turns, sessionId, null);
        for (let i = 0; i < turns.pending.length;) {
            const { seatId, channelId, key, taskId } = turns.pending[i];
            if ((target && target !== seatId) || (channel && channel !== channelId)) {
                i++;
                continue;
            }
            turns.pending.splice(i, 1);
            await tx.createTask(SeatTurnTask, { seatId, key, answer: { taskId, value } }, options);
            if (value !== null) {
                if (!turns.pending.some(t => t.seatId === seatId))
                    await updateSeatStatus(tx, seatId, "idle");
                break;
            }
        }
    }
    return { park, finish };
}
//# sourceMappingURL=turns.js.map
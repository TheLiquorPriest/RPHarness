// The user's word on a question a call waits on (`ApprovalsApi.answer`), from whichever client he
// gave it in: delivered to the call's task in the seat its id names (a chat's, or a session's own), under the
// key the call waits on (Pi's `harness.signal`), where the call reads it at its next pass. A seat no
// run holds is opened for it, so a question kept across a restart is answered the same way. Once the
// harness's close has begun nothing is written: his word is refused as closed, and the question waits
// for the next open, where it is told again.
import type { TaskId } from "@earendil-works/pi-durable";
import type { ApprovalsApi, DurablePort } from "../contract";
import { questionOf } from "../loop/questions";
import { APPROVAL } from "./seat";
import type { Seats } from "./seats";

export function approvalsApi(seats: Seats, port: DurablePort | undefined, closing: () => boolean): ApprovalsApi {
  return {
    async answer(user, id, said) {
      if (closing()) return { answered: false, why: "closed" };
      const at = questionOf(id);
      if (at === undefined) return { answered: false, why: "unknown" };
      // A chat's seat is held by any session of the chat: none is named.
      const owner = { user, ...(at.chat !== undefined ? { chat: at.chat } : {}), session: at.session ?? "" };
      // A question names a database: where none is kept, it names nothing, and none is made by looking.
      if (port !== undefined && !(await Bun.file(await port.file(owner)).exists())) return { answered: false, why: "unknown" };
      const held = await seats.hold(owner, seats.latest);
      try {
        const delivered = await held.seat.harness.signal(at.task as TaskId, APPROVAL, at.key, said.go ? { go: true } : { go: false, ...(said.reason !== undefined ? { reason: said.reason } : {}) }, held.seat.own);
        if (delivered === "delivered") return { answered: true };
        return { answered: false, why: delivered === "duplicate" || delivered === "closed" ? "settled" : "unknown" };
      } finally {
        await held.letGo();
      }
    },
  };
}

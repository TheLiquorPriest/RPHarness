// Resolve without opening a stream. Keep the route on the enrolled runner
// and check the approved complete choice again after asynchronous preparation.
import type { OwnerCandidate, RunOnChange } from "../../contract";
import type { AgentModel, ModelSource, UserChoice } from "../../model/source";
import { exactRoute } from "../../model/call";
import { providerIdOf } from "../../model/book";
import type { Connection } from "../means";
import type { ControlActor } from "./ports";
import { digest, named } from "./identity";

type On = Required<RunOnChange>;
export function routes(models: ModelSource, connection: Connection, initial: AgentModel,
  approved: (candidate: OwnerCandidate, on: On) => boolean) {
  let ready: { on: On; result: ReturnType<ControlActor["resolve"]> } | undefined;
  return {
    resolve(on: On) {
      return ready && digest(on) === digest(ready.on) ? ready.result : undefined;
    },
    async prepare(candidate: OwnerCandidate, current: () => boolean, prior?: RunOnChange, saved?: On) {
      if (candidate.variant.kind !== "runOn" || !current()) return;
      const asked = saved ?? candidate.variant.on;
      const before = prior?.connection ?? connection.id;
      const id = asked.connection ?? before;
      if (!named(id)) return;
      const change = id !== before;
      const model = asked.model ?? (change ? null : prior?.model ?? initial.model.id);
      const effort = asked.effort ?? (change ? undefined : prior?.effort ?? initial.thinkingLevel);
      let on: On | undefined;
      const live = () => !!on && approved(candidate, on);
      const choice: UserChoice & { [exactRoute]: (model: string, effort: string) => boolean } = {
        ...connection.choice, connectionId: id, model, effort, [exactRoute]: (model, effort) => on?.model === model && on.effort === effort && live(),
      };
      const selected = await models.agentModel(choice).catch(() => undefined);
      if (!selected || !current() || (selected.model.provider !== id && selected.model.provider !== providerIdOf(id))
        || (model && selected.model.id !== model) || (effort && selected.thinkingLevel !== effort)) return;
      on = { connection: id, model: selected.model.id, effort: selected.thinkingLevel };
      if (!live() || (saved && digest(saved) !== digest(on))) return;
      const route = {
        model: selected.model, streamFn: selected.streamFn, connection: id, thinkingLevel: on.effort,
        effortSet: selected.asked, canDefer: selected.canDefer,
      };
      ready = { on, result: { route, current: live } };
      return on;
    },
  };
}

// The connection a definition runs on among one user's connections (C28), by its name or its id
// (`default`, or none named, his default connection). Which name holds, and the model and effort on
// it, the harness's settings resolve (`agentConnection`, `agentModel`, `agentEffort`); a run's agents
// are made on the connection `connectionNamed` finds, and the Agents page shows the same.

import type { ConnectionList, ConnectionView } from "../contract";

/** The connection a name finds among the user's connections: `default`, or none (null, undefined), his default; any other name a connection's name or id. Undefined where none is there. */
export function connectionNamed(list: ConnectionList, named: string | null | undefined): ConnectionView | undefined {
  if (named === undefined || named === null || named === "default") return list.default === null ? undefined : list.connections.find((c) => c.id === list.default);
  return list.connections.find((c) => c.name === named || c.id === named);
}

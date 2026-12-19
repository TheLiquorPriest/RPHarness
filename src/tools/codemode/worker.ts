// CONTRACT §5.1. Pi's worker entry only polls a stop flag. Its portable
// server also enforces an interrupt budget. Run that same QuickJS engine
// off the session thread, carrying Pi's result IDs across the worker port.
import { parentPort, workerData } from "node:worker_threads";
import { serveCodemodeRemote, type CodemodeRemoteReply, type VmStartData,
  type CodemodeWasmModule } from "@earendil-works/pi-codemode/portable";

const port = parentPort;
if (port) {
  const { wasm, interrupt, interruptBudget, ...data }: VmStartData & {
    wasm: CodemodeWasmModule; interrupt: SharedArrayBuffer; interruptBudget: number;
  } = workerData;
  const waiting = new Map<number, (reply: CodemodeRemoteReply) => void>();
  port.on("message", (reply: CodemodeRemoteReply) => {
    if (reply?.type !== "result") return;
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  });
  await serveCodemodeRemote({ data, interruptBudget }, async messages => {
    if (Atomics.load(new Int32Array(interrupt), 0)) return { type: "stop" };
    for (const message of messages) port.postMessage(message);
    const call = messages.find(item => item.type === "call");
    return call ? new Promise(resolve => waiting.set(call.id, resolve)) : null;
  }, { wasm, maxInterruptBudget: interruptBudget });
  port.close();
}

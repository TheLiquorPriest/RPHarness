// CONTRACT-SPEC §§6.1, 6.3. Pi MCP's stdio shutdown timer stops at pipe
// close. Preserve the deadline for a POSIX group that outlives its pipes.
import { setTimeout as delay } from "node:timers/promises";
function send(pid, signal) {
    try {
        process.kill(pid, signal);
        return true;
    }
    catch (error) {
        const { code } = error;
        if (code === "ESRCH")
            return false;
        if (process.platform === "darwin" && pid < -1 && code === "EPERM")
            return undefined;
        throw error;
    }
}
async function signalGroup(pid, signal) {
    const sent = send(-pid, signal);
    if (sent !== undefined)
        return sent;
    // Darwin skips zombies in group signals. Retry the whole group first
    // since descendants can outlive the leader. A PID probe still sees a
    // zombie leader until waitpid, so keep polling while it is visible.
    await delay(10);
    return send(-pid, signal) ?? send(pid, 0);
}
export async function reapGroup(pid, grace = 2_000) {
    if (process.platform === "win32" || pid <= 1 || !Number.isSafeInteger(pid))
        throw new Error("invalid_group");
    if (!await signalGroup(pid, "SIGTERM"))
        return;
    const until = performance.now() + grace;
    while (performance.now() < until) {
        await delay(Math.min(20, until - performance.now()));
        if (!await signalGroup(pid, 0))
            return;
    }
    if (!await signalGroup(pid, "SIGKILL"))
        return;
    // Wait for the OS to retire the group, including reparented descendants.
    for (let i = 0; i < 100; i++) {
        if (!await signalGroup(pid, 0))
            return;
        await delay(10);
    }
    throw new Error("protocol_group_survived");
}
//# sourceMappingURL=process-group.js.map
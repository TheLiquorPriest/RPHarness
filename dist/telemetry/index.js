// CONTRACT §8.1. Keep Pi's native recorder and detached, ordered snapshots.
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
export * from "./spans/index.js";
export function createInMemoryTelemetryCollector() {
    return new InMemoryTelemetryContext();
}
//# sourceMappingURL=index.js.map
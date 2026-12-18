// PLAN §§3,5. Pi owns provider dispatch, request auth and event streams.
// Observe each stream's terminal result once without consuming its events.
import type { Api, AssistantMessageEventStream, Context, CredentialStore, Model } from "@earendil-works/pi-ai";
import { createModels, type CreateModelsOptions, type MutableModels } from "@earendil-works/pi-ai/models";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { createCredentialStore } from "./credentials/store.ts";
import { createCalibration, type EstimateOptions } from "./estimate/calibration.ts";
export * from "./credentials/store.ts";
export * from "./estimate/calibration.ts";
export * from "./retry/refusal.ts";
export { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
export { builtinProviders } from "@earendil-works/pi-ai/providers/all";

export type RphModels = MutableModels & {
  calibration: ReturnType<typeof createCalibration>;
  unpricedTokens: ReadonlyMap<string, number>;
};
export type ModelOptions = Omit<CreateModelsOptions, "credentials"> & {
  credentials?: CredentialStore;
  telemetry?: TelemetryContext;
  estimate?: EstimateOptions;
  weight?: number;
};

export function createRphModels(options: ModelOptions = {}): RphModels {
  const { credentials, telemetry, estimate, weight, ...pi } = options;
  // No implicit environment or file discovery outside the models port.
  const models = createModels({ authContext: { async env() { return undefined; }, async fileExists() { return false; } },
    ...pi, credentials: createCredentialStore(credentials) });
  const calibration = createCalibration(estimate, weight);
  const unpricedTokens = new Map<string, number>();
  function decorate(model: Model<Api>) {
    return { ...model, estimate: calibration.estimate(model.provider + "/" + model.id) };
  }
  const list = models.getModels.bind(models);
  models.getModel = (provider, id) => {
    const model = list(provider).find(item => item.id === id);
    return model && decorate(model);
  };
  models.getModels = provider => list(provider).map(decorate);
  const available = models.getAvailable.bind(models);
  models.getAvailable = async (provider, auth) => (await available(provider, auth)).map(decorate);

  function observe(model: Model<Api>, context: Context, stream: AssistantMessageEventStream) {
    const key = model.provider + "/" + model.id;
    const report = stream.result().then(message => {
      const { usage } = message;
      const count = usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      if (count && !usage.cost.totalFromProvider && !usage.cost.total) {
        unpricedTokens.set(key, (unpricedTokens.get(key) ?? 0) + count);
      }
      if (message.stopReason !== "error" && message.stopReason !== "aborted")
        calibration.observe(key, normalizeContext(context).messages, usage);
      return { tokens: count, stop: message.stopReason };
    });
    if (telemetry) {
      void telemetry.startSpan({ name: "rph.model", attributes: { model: key } }, async span => {
        span.setAttributes(await report);
      }).catch(() => {});
    }
    void report.catch(() => {});
    return stream;
  }
  const simple = models.streamSimple.bind(models);
  const stream = models.stream.bind(models);
  models.streamSimple = (model, context, options) => observe(model, context, simple(model, context, options));
  models.stream = (model, context, options) => observe(model, context, stream(model, context, options));
  return Object.assign(models, { calibration, unpricedTokens });
}

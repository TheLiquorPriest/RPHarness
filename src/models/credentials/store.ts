// PLAN §§3,5. Pi owns credential serialization, OAuth refresh and status
// metadata. Only the models port can open the backing secrets document.
import { InMemoryCredentialStore, type CredentialStore, type AuthOperationOptions, type AuthEvent,
  type AuthPrompt, type LoginOptions, type Models } from "@earendil-works/pi-ai";

export function createCredentialStore(document: CredentialStore = new InMemoryCredentialStore()): CredentialStore {
  // Keep the document behind a closure. A connection, actor, or serialized
  // models object cannot acquire even a reference to the credential map.
  return {
    async read(provider, options) { return structuredClone(await document.read(provider, options)); },
    async list(options?: AuthOperationOptions) {
      return (await document.list(options)).map(({ providerId, type }) => ({ providerId, type }));
    },
    async modify(provider, fn, options) {
      const value = await document.modify(provider, async current =>
        structuredClone(await fn(structuredClone(current))), options);
      return structuredClone(value);
    },
    delete(provider, options) { return document.delete(provider, options); },
  };
}

// Private resolution only. Pi's AuthResult is already request-shaped and
// cannot distinguish a bearer derived from OAuth from an ordinary API key.
export type ModelAuth =
  | { kind: "api_key"; apiKey: string }
  | { kind: "oauth"; provider: string; accountId?: string; accessToken: string;
      refreshToken?: string; expiresAt?: number; deviceId?: string }
  | { kind: "env"; env: Readonly<Record<string, string>> }
  | { kind: "none" };

export async function resolveModelAuth(models: Models, credentials: CredentialStore, provider: string,
  options?: AuthOperationOptions): Promise<ModelAuth | undefined> {
  const resolved = await models.getAuth(provider, options);
  if (!resolved) return;
  // Host resolution uses the exact discriminant as source. Do not turn its
  // OAuth bearer or keyless transport into an API-key credential.
  if (resolved.source === "none") return { kind: "none" };
  if (resolved.source === "env" && resolved.env) return { kind: "env", env: resolved.env };
  if (resolved.source === "oauth") {
    if (!resolved.auth.apiKey) throw new Error("oauth_access_unavailable");
    return { kind: "oauth", provider, accessToken: resolved.auth.apiKey };
  }
  const credential = await credentials.read(provider, options);
  if (credential?.type === "oauth") {
    const { access, refresh, expires, accountId, deviceId } = credential;
    return { kind: "oauth", provider, accessToken: access, refreshToken: refresh, expiresAt: expires,
      ...(typeof accountId === "string" && { accountId }), ...(typeof deviceId === "string" && { deviceId }) };
  }
  if (resolved.env && !credential?.key) return { kind: "env", env: resolved.env };
  if (resolved.auth.apiKey !== undefined) return { kind: "api_key", apiKey: resolved.auth.apiKey };
  return { kind: "none" };
}

export type SignInStep =
  | { type: "authorize_url"; url: string; instructions?: string }
  | Extract<AuthEvent, { type: "device_code" }>
  | { type: "prompt_code"; prompt: AuthPrompt }
  | { type: "complete" };
export type SignInOptions = LoginOptions & {
  // The host owns a persistent ID for the installation, independent of logout
  // or credential rotation. No discovery of local files or process variables.
  getDeviceId(): string;
  signal?: AbortSignal;
  notify(step: Exclude<SignInStep, { type: "prompt_code" }>): void;
  prompt(step: Extract<SignInStep, { type: "prompt_code" }>): Promise<string>;
};

export async function signIns(models: Models, provider: string, options: SignInOptions) {
  const { signal, agentName } = options;
  await models.login(provider, "oauth", {
    signal,
    notify(event) {
      if (event.type === "auth_url") options.notify({ ...event, type: "authorize_url" });
      if (event.type === "device_code") options.notify(event);
    },
    prompt(prompt) {
      const signals = [signal, prompt.signal].filter((s): s is AbortSignal => s !== undefined);
      const active = AbortSignal.any(signals);
      active.throwIfAborted();
      return options.prompt({ type: "prompt_code", prompt: { ...prompt, signal: active } });
    },
  }, { agentName, getDeviceId: () => options.getDeviceId() });
  options.notify({ type: "complete" });
}

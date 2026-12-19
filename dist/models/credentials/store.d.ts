import { type CredentialStore, type AuthOperationOptions, type AuthEvent, type AuthPrompt, type LoginOptions, type Models } from "@earendil-works/pi-ai";
export declare function createCredentialStore(document?: CredentialStore): CredentialStore;
export type ModelAuth = {
    kind: "api_key";
    apiKey: string;
} | {
    kind: "oauth";
    provider: string;
    accountId?: string;
    accessToken: string;
    refreshToken?: string;
    expiresAt?: number;
    deviceId?: string;
} | {
    kind: "env";
    env: Readonly<Record<string, string>>;
} | {
    kind: "none";
};
export declare function resolveModelAuth(models: Models, credentials: CredentialStore, provider: string, options?: AuthOperationOptions): Promise<ModelAuth | undefined>;
export type SignInStep = {
    type: "authorize_url";
    url: string;
    instructions?: string;
} | Extract<AuthEvent, {
    type: "device_code";
}> | {
    type: "prompt_code";
    prompt: AuthPrompt;
} | {
    type: "complete";
};
export type SignInOptions = LoginOptions & {
    getDeviceId(): string;
    signal?: AbortSignal;
    notify(step: Exclude<SignInStep, {
        type: "prompt_code";
    }>): void;
    prompt(step: Extract<SignInStep, {
        type: "prompt_code";
    }>): Promise<string>;
};
export declare function signIns(models: Models, provider: string, options: SignInOptions): Promise<void>;
//# sourceMappingURL=store.d.ts.map
// PLAN §§3,5. Pi owns credential serialization, OAuth refresh and status
// metadata. Only the models port can open the backing secrets document.
import { InMemoryCredentialStore, type CredentialStore, type AuthOperationOptions } from "@earendil-works/pi-ai";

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

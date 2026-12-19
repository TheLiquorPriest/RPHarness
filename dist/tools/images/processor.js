// CONTRACT §4.3. Pi Durable's pi-images adapter owns orientation, decoding
// and byte fitting. Its Node launcher cannot take bundled paths or cancel
// a running decode, so each processor runs one terminable worker at a time.
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { AgentDoc, GenerationTask, hook } from "@earendil-works/pi-durable";
import { createFitImagesExtension, fitImages } from "@earendil-works/pi-durable/images/fit";
import { imageLimits } from "@earendil-works/pi-durable/tools";
function resolveImageAsset(envKey, siblingName) {
    const fromEnv = process.env[envKey];
    if (fromEnv) {
        const resolved = fromEnv.startsWith("file:")
            ? fileURLToPath(fromEnv)
            : isAbsolute(fromEnv)
                ? fromEnv
                : fileURLToPath(new URL(fromEnv, import.meta.url));
        if (existsSync(resolved))
            return resolved;
    }
    // Bundled worker, bundled entry, or a compiled dist/tools/images module.
    for (const prefix of ["./", "./workers/", "../../workers/"]) {
        const path = fileURLToPath(new URL(prefix + siblingName, import.meta.url));
        if (existsSync(path))
            return path;
    }
    return undefined;
}
export function createBundledPiImages(options = {}) {
    const workerPath = options.workerPath ?? resolveImageAsset("RPH_IMAGES_WORKER", "pi-images-worker.js") ??
        new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js", import.meta.url);
    // The distribution names the pi-images module photon_rs_bg.wasm. Source
    // installations use the same bytes from the upstream package export.
    const wasm = String(options.wasmPath ?? resolveImageAsset("RPH_IMAGES_WASM", "photon_rs_bg.wasm") ??
        import.meta.resolve("@earendil-works/pi-images/pi-images.wasm"));
    let idle = Promise.resolve();
    return {
        async prepare(bytes, mimeType, limits, signal = options.signal) {
            signal?.throwIfAborted();
            if (![limits.maxWidth, limits.maxHeight, limits.maxBytes].every(n => Number.isSafeInteger(n) && n > 0))
                return undefined;
            const previous = idle;
            const turn = Promise.withResolvers();
            idle = turn.promise;
            await previous;
            let worker;
            let abort;
            try {
                signal?.throwIfAborted();
                const workerData = { bytes, mimeType, limits, wasm };
                const thread = worker = new Worker(workerPath, { workerData });
                return await new Promise((resolve, reject) => {
                    abort = () => reject(signal?.reason);
                    signal?.addEventListener("abort", abort, { once: true });
                    thread.once("message", resolve);
                    thread.once("error", reject);
                    thread.once("exit", () => reject(new Error("image_worker_exit")));
                    if (signal?.aborted)
                        abort();
                });
            }
            finally {
                if (abort)
                    signal?.removeEventListener("abort", abort);
                try {
                    await worker?.terminate();
                }
                finally {
                    turn.resolve();
                }
            }
        },
    };
}
export function createRphFitImagesExtension(options = {}) {
    const processor = createBundledPiImages(options);
    const extension = createFitImagesExtension(processor);
    // Hosts can use the same operation before submit. Pi 1.10 only has an
    // afterTool hook for persistence, so also cover earlier user entries here.
    async function fitInput(content, model) {
        if (typeof content === "string")
            return content;
        const fitted = await fitImages(content, imageLimits(model), processor);
        options.signal?.throwIfAborted();
        if (fitted.kind === "unchanged")
            return content;
        if (fitted.content.length !== content.length)
            throw new Error("image_unavailable");
        return fitted.content;
    }
    return { ...extension, fitInput, hooks: [...extension.hooks ?? [], hook(GenerationTask, {
                async beforeRequest({ messages }, api, ctx) {
                    let adjusted;
                    let model;
                    for (const [index, message] of messages.entries()) {
                        if (message.role !== "user" || typeof message.content === "string" ||
                            !message.content.some(item => item.type === "image"))
                            continue;
                        if (!model) {
                            const ref = (await api.snapshot(AgentDoc, api.conversationId, ctx))?.model;
                            if (ref)
                                model = api.models.getModel(ref.provider, ref.modelId);
                        }
                        const content = await fitInput(message.content, model);
                        if (content !== message.content) {
                            adjusted ??= [...messages];
                            adjusted[index] = { ...message, content };
                        }
                    }
                    if (adjusted)
                        return { messages: adjusted };
                },
            })] };
}
//# sourceMappingURL=processor.js.map
// PLAN §§2,7 W4. Pi Durable's pi-images adapter owns orientation, decoding
// and byte fitting. Its Node launcher cannot take bundled paths or cancel
// a running decode, so each request owns a terminable worker.
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { ImageLimits, ImageProcessor, PreparedImage } from "@earendil-works/pi-durable/tools";

function resolveImageAsset(envKey: string, siblingName: string): string | undefined {
  const fromEnv = process.env[envKey];
  if (fromEnv) {
    const resolved = fromEnv.startsWith("file:")
      ? fileURLToPath(fromEnv)
      : isAbsolute(fromEnv)
        ? fromEnv
        : fileURLToPath(new URL(fromEnv, import.meta.url));
    if (existsSync(resolved)) return resolved;
  }
  const sibling = fileURLToPath(new URL(`./${siblingName}`, import.meta.url));
  if (existsSync(sibling)) return sibling;
  return undefined;
}

export type BundledImagesOptions = {
  wasmPath?: string | URL;
  workerPath?: string | URL;
  signal?: AbortSignal;
};
export type ImageRequest = {
  bytes: Uint8Array;
  mimeType: string;
  limits: ImageLimits;
  wasm: string;
};
export function createBundledPiImages(options: BundledImagesOptions = {}) {
  const workerPath = options.workerPath ?? resolveImageAsset("RPH_IMAGES_WORKER", "pi-images-worker.js") ?? new URL("./worker.ts", import.meta.url);
  return {
    async prepare(bytes: Uint8Array, mimeType: string, limits: ImageLimits, signal = options.signal) {
      signal?.throwIfAborted();
      if (![limits.maxWidth, limits.maxHeight, limits.maxBytes].every(n => Number.isSafeInteger(n) && n > 0))
        return undefined;
      const wasm = String(options.wasmPath ?? resolveImageAsset("RPH_IMAGES_WASM", "pi-images.wasm") ?? import.meta.resolve("@earendil-works/pi-images/pi-images.wasm"));
      const workerData: ImageRequest = { bytes, mimeType, limits, wasm };
      const worker = new Worker(workerPath, { workerData });
      let abort: (() => void) | undefined;
      try {
        return await new Promise<PreparedImage | undefined>((resolve, reject) => {
          abort = () => reject(signal?.reason);
          signal?.addEventListener("abort", abort, { once: true });
          worker.once("message", resolve);
          worker.once("error", reject);
          worker.once("exit", () => reject(new Error("image_worker_exit")));
          if (signal?.aborted) abort();
        });
      } finally {
        if (abort) signal?.removeEventListener("abort", abort);
        await worker.terminate();
      }
    },
  } satisfies ImageProcessor;
}

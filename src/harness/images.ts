// The one picture processor of the harness: pi-images' WebAssembly, compiled once a process, behind
// Pi Durable's own `ImageProcessor` (`createPiImages`) and pi-images' `check`. Everything that reads,
// sizes or fits a picture takes it from here: the tool that draws pictures now; the fitting of a tool's
// pictures to the agent's model and the reading of a picture in the files after it.
//
// A bundle has no package to resolve, so the WebAssembly is found as the shipped guidance is
// (`shipped.ts`): at the path in `RPH_IMAGES_WASM`, relative to the bundle, where the host's build
// copied the file beside it; else where the installed package resolves. Pi Durable's own Node loader
// (`createNodePiImages`) resolves the package alone, which a bundle cannot. Where neither place
// holds it, the log says once where it was looked for, and every picture is had without it: its size
// unknown, and nothing made ready for a model.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createPiImages } from "@earendil-works/pi-durable/images/pi-images";
import type { ImageLimits, ImageProcessor, PreparedImage } from "@earendil-works/pi-durable/tools";
import { compileImages, openImageJob } from "@earendil-works/pi-images";
import type { Log } from "../contract";

/** pi-images' WebAssembly, as its package exports it. */
const WASM = "@earendil-works/pi-images/pi-images.wasm";

/** The picture processor, loaded at its first use. */
export class Images {
  readonly #log: Log;
  readonly #at: string | undefined;
  #module: Promise<WebAssembly.Module | undefined> | undefined;
  #processor: ImageProcessor | undefined;

  /** `at`: the path in `RPH_IMAGES_WASM`, where the host's build put one. */
  constructor(log: Log, at: string | undefined = process.env.RPH_IMAGES_WASM) {
    this.#log = log;
    this.#at = at;
  }

  /** The compiled module, found and compiled once; none where neither place holds it, which the log was told the first time. */
  #compiled(): Promise<WebAssembly.Module | undefined> {
    this.#module ??= (async () => {
      const looked: string[] = [];
      const places: (() => string)[] = [...(this.#at !== undefined ? [() => fileURLToPath(new URL(this.#at as string, import.meta.url))] : []), () => createRequire(import.meta.url).resolve(WASM)];
      for (const place of places) {
        let path: string | undefined;
        try {
          path = place();
          return await compileImages(new Uint8Array(await readFile(path)));
        } catch (error) {
          looked.push(path !== undefined ? `${path}: ${String(error)}` : `${WASM}: ${String(error)}`);
        }
      }
      this.#log.warn("The picture processor was not found: no picture is sized or made ready for a model.", { looked });
      return undefined;
    })();
    return this.#module;
  }

  /** Pi Durable's processor on pi-images, for `prepare` and for a tool set's `images`; none where the WebAssembly was not found. */
  async processor(): Promise<ImageProcessor | undefined> {
    if (this.#processor !== undefined) return this.#processor;
    const module = await this.#compiled();
    if (module === undefined) return undefined;
    this.#processor ??= createPiImages(module);
    return this.#processor;
  }

  /** A picture's size in pixels, as stored, read by decoding it; none where it does not decode or the processor was not found. */
  async size(bytes: Uint8Array): Promise<{ width: number; height: number } | undefined> {
    const module = await this.#compiled();
    if (module === undefined) return undefined;
    const job = await openImageJob(module);
    try {
      const size = job.check(bytes);
      return size !== undefined ? { width: size.width, height: size.height } : undefined;
    } catch {
      // A trap (pi-images' memory ceiling, a panic) closed the job: the picture is had unsized.
      return undefined;
    } finally {
      try {
        job.close();
      } catch {
        // Closed already by its trap.
      }
    }
  }

  /** A picture made ready for a model within `limits` (`PreparedImage`); none where it cannot be, or the processor was not found. */
  async prepare(bytes: Uint8Array, mimeType: string, limits: ImageLimits): Promise<PreparedImage | undefined> {
    const processor = await this.processor();
    return processor === undefined ? undefined : processor.prepare(bytes, mimeType, limits).catch(() => undefined);
  }
}

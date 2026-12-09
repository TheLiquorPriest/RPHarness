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
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPiImages } from "@earendil-works/pi-durable/images/pi-images";
import type { ImageLimits, ImageProcessor, PreparedImage } from "@earendil-works/pi-durable/tools";
import { compileImages, openImageJob } from "@earendil-works/pi-images";
import type { Clock, Log } from "../contract";

/** pi-images' WebAssembly, as its package exports it. */
const WASM = "@earendil-works/pi-images/pi-images.wasm";

/**
 * The type a picture's bytes are, by their first bytes, of the five pi-images decodes (PNG, JPEG, GIF,
 * WebP, BMP); none for any other. Pi reads it the same way and does not export how.
 */
function typeOf(bytes: Uint8Array): string | undefined {
  const starts = (...head: number[]): boolean => head.every((byte, at) => bytes[at] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  if (starts(0x42, 0x4d)) return "image/bmp";
  return undefined;
}

/** The picture processor, loaded at its first use. */
export class Images {
  readonly #log: Log;
  readonly #at: string | undefined;
  #module: Promise<WebAssembly.Module | undefined> | undefined;
  #processor: ImageProcessor | undefined;

  /** `at`: where the host's build put the module (`CreateHarnessOptions.picturesModule`, else `RPH_IMAGES_WASM`): a path, or one relative to the built file. */
  constructor(log: Log, at: string | undefined = process.env.RPH_IMAGES_WASM) {
    this.#log = log;
    this.#at = at;
  }

  /** The compiled module, found and compiled once; none where neither place holds it, which the log was told the first time. */
  #compiled(): Promise<WebAssembly.Module | undefined> {
    this.#module ??= (async () => {
      const looked: string[] = [];
      // The place given is a path, never an address: a `#` or a `?` in a folder's name is part of it. A relative one is read from the built file's folder.
      const given = this.#at === undefined ? [] : [() => resolve(dirname(fileURLToPath(import.meta.url)), this.#at as string)];
      const places: (() => string)[] = [...given, () => createRequire(import.meta.url).resolve(WASM)];
      for (const [at, place] of places.entries()) {
        let path: string | undefined;
        try {
          path = place();
          const compiled = await compileImages(new Uint8Array(await readFile(path)));
          this.#log.debug("The picture processor was found.", { at: path });
          return compiled;
        } catch (error) {
          looked.push(path !== undefined ? `${path}: ${String(error)}` : `${WASM}: ${String(error)}`);
          // The place the host gave holds no module: said once, before the installed package is tried.
          if (at === 0 && given.length > 0) this.#log.warn("The picture processor's module could not be loaded from the place the host gave; the installed package's own is tried.", { at: path ?? String(this.#at), error: String(error) });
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

  /**
   * A processor for fitting pictures to a model (Pi's `fitImage` and `fitImages`), found and
   * compiled at the first picture it fits, never before: where none is found, each picture goes as it
   * came, as every picture is had without it. A fit that has not ended `within` milliseconds
   * (`calls.pictureFitSeconds`), on `clock`, fails, and the fit leaves its picture out.
   */
  fitting(clock: Pick<Clock, "setTimeout" | "clearTimeout">, within: () => number | Promise<number>): ImageProcessor {
    return {
      prepare: async (bytes, mimeType, limits) => {
        const processor = await this.processor();
        if (processor === undefined) return { data: Buffer.from(bytes).toString("base64"), mimeType };
        const ms = await within();
        const late = Promise.withResolvers<never>();
        const timer = clock.setTimeout(() => late.reject(new Error(`no fit within ${ms} ms`)), ms);
        try {
          return await Promise.race([processor.prepare(bytes, mimeType, limits), late.promise]);
        } finally {
          clock.clearTimeout(timer);
        }
      },
    };
  }

  /** A picture's size in pixels and the type its bytes are, read by decoding it; none where it does not decode, is of no type it decodes, or the processor was not found. */
  async check(bytes: Uint8Array): Promise<{ width: number; height: number; mimeType: string } | undefined> {
    const mimeType = typeOf(bytes);
    if (mimeType === undefined) return undefined;
    const size = await this.size(bytes);
    return size === undefined ? undefined : { ...size, mimeType };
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

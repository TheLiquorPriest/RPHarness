// The one picture processor of the harness: pi-images' WebAssembly behind Pi Durable's own thread
// host (`createNodePiImages`), which fits pictures in a worker thread, off the thread the harness
// works on, and pi-images' `check`, which sizes them here. Everything that reads, sizes or fits a
// picture takes it from here: the tool that draws pictures; the fitting of a tool's pictures and of a
// host's to the agent's model; the reading of a picture in the files.
//
// A bundle has no package to resolve, so the WebAssembly is found as the shipped guidance is
// (`shipped.ts`): at the place the host gives (`CreateHarnessOptions.pictures.module`, else
// `RPH_IMAGES_WASM`), a path, relative to the bundle where it is not whole; else where the installed
// package resolves. The worker's own file is Pi's, beside its package, or the one the host built from
// Pi's worker entry and names (`pictures.worker`). Where no module is found, the log says once where it
// was looked for, and every picture is had without it: its size unknown, and nothing made ready for a
// model. Where no worker can start, Pi fits on the calling thread, which the log says once; a fit there
// cannot be ended, and its bound (`calls.pictureFitSeconds`) is judged as it returns.
import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import type { ImageLimits, ImageProcessor, PreparedImage } from "@earendil-works/pi-durable/tools";
import { compileImages, openImageJob } from "@earendil-works/pi-images";
import type { Clock, Log } from "../contract";

/** pi-images' WebAssembly, as its package exports it. */
const WASM = "@earendil-works/pi-images/pi-images.wasm";

/** A place a host gave, read as a path, never an address (a `#` or a `?` in a folder's name is part of it): one not whole is read from the built file's folder. */
export function fromBundle(place: string): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), place);
}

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

/** Where pi-images' module and Pi's worker file for it lie, as a host's build placed them: each a path, or one relative to the built file. */
export interface PicturePlaces {
  module?: string;
  worker?: string;
}

/** The types of picture a model takes: of those pi-images decodes, all but BMP. */
const TAKEN: Readonly<Record<string, true>> = { "image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true };

/** Validated WebAssembly module paths cached by file identity (`mtimeMs` and `size`) across harness instances. */
const VALIDATED = new Map<string, { mtimeMs: number; size: number }>();

/** Compiled WebAssembly modules cached by file identity (`mtimeMs` and `size`) across harness instances. */
const COMPILED = new Map<string, { mtimeMs: number; size: number; module: WebAssembly.Module }>();

/** The picture processor, loaded at its first use. */
export class Images {
  readonly #log: Log;
  readonly #at: string | undefined;
  readonly #worker: string | undefined;
  #place: Promise<string | undefined> | undefined;
  #module: Promise<{ module: WebAssembly.Module; at: string } | undefined> | undefined;
  #threads: Promise<ImageProcessor | undefined> | undefined;
  /** Whether Pi said no worker could start: pictures are fitted on the calling thread. */
  #fellBack = false;

  /** `places`: where the host's build put the module and the worker's file (`CreateHarnessOptions.pictures`); the module's, where it gives none, `RPH_IMAGES_WASM`'s. */
  constructor(log: Log, places: PicturePlaces = {}) {
    this.#log = log;
    this.#at = places.module ?? process.env.RPH_IMAGES_WASM;
    this.#worker = places.worker === undefined ? undefined : fromBundle(places.worker);
  }

  /** The validated module's place, found once; none where neither place holds a valid WebAssembly module, which the log was told the first time. */
  #located(): Promise<string | undefined> {
    this.#place ??= (async () => {
      const looked: string[] = [];
      // The place given is a path, never an address: a `#` or a `?` in a folder's name is part of it. A relative one is read from the built file's folder.
      const given = this.#at === undefined ? [] : [() => fromBundle(this.#at as string)];
      const places: (() => string)[] = [...given, () => createRequire(import.meta.url).resolve(WASM)];
      for (const [at, place] of places.entries()) {
        let path: string | undefined;
        try {
          path = place();
          const info = await stat(path);
          const cached = VALIDATED.get(path);
          if (cached === undefined || cached.mtimeMs !== info.mtimeMs || cached.size !== info.size) {
            const bytes = new Uint8Array(await readFile(path));
            if (!WebAssembly.validate(bytes)) throw new Error("not a WebAssembly module");
            VALIDATED.set(path, { mtimeMs: info.mtimeMs, size: info.size });
          }
          this.#log.debug("The picture processor was found.", { at: path });
          return path;
        } catch (error) {
          looked.push(path !== undefined ? `${path}: ${String(error)}` : `${WASM}: ${String(error)}`);
          // The place the host gave holds no module: said once, before the installed package is tried.
          if (at === 0 && given.length > 0) this.#log.warn("The picture processor's module could not be loaded from the place the host gave; the installed package's own is tried.", { at: path ?? String(this.#at), error: String(error) });
        }
      }
      this.#log.warn("The picture processor was not found: no picture is sized or made ready for a model.", { looked });
      return undefined;
    })();
    return this.#place;
  }

  /** The compiled module and its place, found and compiled once; none where neither place holds it, which the log was told the first time. */
  #compiled(): Promise<{ module: WebAssembly.Module; at: string } | undefined> {
    this.#module ??= (async () => {
      const at = await this.#located();
      if (at === undefined) return undefined;
      try {
        const info = await stat(at);
        const cached = COMPILED.get(at);
        if (cached !== undefined && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
          return { module: cached.module, at };
        }
        const module = await compileImages(new Uint8Array(await readFile(at)));
        COMPILED.set(at, { mtimeMs: info.mtimeMs, size: info.size, module });
        return { module, at };
      } catch {
        return undefined;
      }
    })();
    return this.#module;
  }

  /**
   * Pi Durable's processor on pi-images, in its worker thread (`createNodePiImages`), over the module
   * found and the worker's file given; none where the WebAssembly was not found. Where no worker can
   * start, Pi fits on the calling thread from then on, and the log says so once.
   */
  async processor(): Promise<ImageProcessor | undefined> {
    this.#threads ??= (async () => {
      const at = await this.#located();
      if (at === undefined) return undefined;
      return createNodePiImages({
        module: at,
        ...(this.#worker !== undefined ? { workerFile: this.#worker } : {}),
        onFallback: (cause) => {
          this.#fellBack = true;
          this.#log.warn("The picture processor's worker could not be started, so pictures are fitted on the harness's own thread: a large picture holds every chat's work while it is fitted, and the bound on a fit is judged only when the fit returns.", { cause: String(cause) });
        },
      });
    })();
    return this.#threads;
  }

  /**
   * A processor for fitting pictures to a model (Pi's `fitImage` and `fitImages`), found at the first
   * picture it fits, never before: where none is found, each picture goes as it came, as every picture
   * is had without it. A fit that has not ended `within` milliseconds (`calls.pictureFitSeconds`), on
   * `clock`, is ended by its signal, which ends its worker (the next picture is fitted on a fresh one),
   * and the fit leaves its picture out. On the calling thread, where it cannot be ended, a fit that
   * returns past its bound is left out as it returns.
   */
  fitting(clock: Pick<Clock, "setTimeout" | "clearTimeout">, within: () => number | Promise<number>): ImageProcessor {
    return {
      prepare: async (bytes, mimeType, limits) => {
        const processor = await this.processor();
        if (processor === undefined) return { data: Buffer.from(bytes).toString("base64"), mimeType };
        const ms = await within();
        const ended = new AbortController();
        const timer = clock.setTimeout(() => ended.abort(new Error(`no fit within ${ms} ms`)), ms);
        const began = performance.now();
        try {
          const prepared = await processor.prepare(bytes, mimeType, limits, { signal: ended.signal });
          if (this.#fellBack && performance.now() - began > ms) throw new Error(`no fit within ${ms} ms`);
          return prepared;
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

  /** The type a picture's bytes are by their first bytes (`head` enough of them), of the five pi-images decodes; none for any other. */
  type(head: Uint8Array): string | undefined {
    return typeOf(head);
  }

  /**
   * The type of picture `bytes` are, of those a model takes (PNG, JPEG, GIF, WebP), where pi-images
   * decodes them; where the processor was not found, by their first bytes alone. None for any other
   * bytes: a file named like a picture that holds none is no picture.
   */
  async taken(bytes: Uint8Array): Promise<string | undefined> {
    const mimeType = typeOf(bytes);
    if (mimeType === undefined || TAKEN[mimeType] !== true) return undefined;
    if ((await this.#compiled()) === undefined) return mimeType;
    return (await this.size(bytes)) === undefined ? undefined : mimeType;
  }

  /** A picture's size in pixels, as stored, read by decoding it; none where it does not decode or the processor was not found. */
  async size(bytes: Uint8Array): Promise<{ width: number; height: number } | undefined> {
    const found = await this.#compiled();
    if (found === undefined) return undefined;
    const job = await openImageJob(found.module);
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

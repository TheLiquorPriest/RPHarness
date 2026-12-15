// Pi Durable's thread host for pi-images, as this repository's patch gives it to a host of the package
// (`patches/@earendil-works%2Fpi-durable@1.10.0.patch`, 4.84): the place of the module the worker
// compiles, and of the worker's own file where it is not beside the package (a one-file build); one
// image's work ended by its signal, which ends the thread and lets the next image start a fresh one;
// and a word when no thread can start and the images are prepared on the calling thread. Tested as
// Pi tests them, on the real pi-images, so that a move of the pin that loses a hunk fails here.
import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";

const WASM = createRequire(import.meta.url).resolve("@earendil-works/pi-images/pi-images.wasm");
const WORKER = "@earendil-works/pi-durable/images/pi-images/node-worker";

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A PNG of `width` by `height`, its pixels varied so that it does not compress to nothing. */
function png(width: number, height: number): Uint8Array {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x += 1) {
      raw[row + 1 + x * 3] = (x * 7) & 255;
      raw[row + 2 + x * 3] = (y * 5) & 255;
      raw[row + 3 + x * 3] = (x ^ y) & 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())]);
}

/** A folder of the test's own, taken away after `run`. */
async function inFolder<T>(run: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(process.env.TMPDIR ?? ".", "pi-images-thread-"));
  try {
    return await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const WIDE = png(2100, 1);

test("the worker compiles the module at the place given, a path with a # in a folder's name, not the installed package's", async () => {
  await inFolder(async (folder) => {
    await mkdir(join(folder, "C#"));
    const module = join(folder, "C#", "pi-images.wasm");
    await writeFile(module, "Fixture: no module.");
    const broken = await createNodePiImages({ module });
    await expect(broken.prepare(WIDE, "image/png", DEFAULT_IMAGE_LIMITS)).rejects.toThrow();
    await copyFile(WASM, module);
    const images = await createNodePiImages({ module });
    expect((await images.prepare(WIDE, "image/png", DEFAULT_IMAGE_LIMITS))?.resized?.to).toEqual({ width: 2000, height: 1 });
  });
});

test("a one-file host gives the worker's own file, built from the package's worker entry, and the module beside it: the worker needs no package", async () => {
  await inFolder(async (folder) => {
    const built = await Bun.build({ entrypoints: [createRequire(import.meta.url).resolve(WORKER)], target: "bun", outdir: folder, naming: "images-worker.js" });
    expect(built.success).toBe(true);
    await copyFile(WASM, join(folder, "pi-images.wasm"));
    const images = await createNodePiImages({ module: join(folder, "pi-images.wasm"), workerFile: join(folder, "images-worker.js") });
    expect((await images.prepare(WIDE, "image/png", DEFAULT_IMAGE_LIMITS))?.resized?.to).toEqual({ width: 2000, height: 1 });
  });
});

test("one image's work past its signal is ended with its thread, the caller's thread never stood still, and the next image is prepared on a fresh one", async () => {
  const images = await createNodePiImages();
  const large = png(5000, 4000);
  // Warm: the thread started and the module compiled, so the next fit is the work alone.
  await images.prepare(WIDE, "image/png", DEFAULT_IMAGE_LIMITS);
  const gaps: number[] = [];
  let last = performance.now();
  const ticking = setInterval(() => {
    const now = performance.now();
    gaps.push(now - last);
    last = now;
  }, 1);
  try {
    const whole = performance.now();
    const fitted = await images.prepare(large, "image/png", DEFAULT_IMAGE_LIMITS);
    const took = performance.now() - whole;
    expect(fitted?.resized?.to).toEqual({ width: 2000, height: 1600 });
    console.log(JSON.stringify({ fit: "5000x4000 on the worker", ms: Math.round(took), ticks: gaps.length, longestGapMs: Math.round(Math.max(...gaps)) }));
    // The caller's timers ran all through it.
    expect(gaps.length).toBeGreaterThan(took / 10);
    gaps.length = 0;
    const ended = performance.now();
    await expect(images.prepare(large, "image/png", DEFAULT_IMAGE_LIMITS, { signal: AbortSignal.timeout(5) })).rejects.toThrow();
    const endedMs = performance.now() - ended;
    console.log(JSON.stringify({ fit: "5000x4000 with a 5 ms signal", endedAfterMs: Math.round(endedMs) }));
    expect(endedMs).toBeLessThan(took);
  } finally {
    clearInterval(ticking);
  }
  expect((await images.prepare(WIDE, "image/png", DEFAULT_IMAGE_LIMITS))?.resized?.to).toEqual({ width: 2000, height: 1 });
});

test("where no worker can start, the images are prepared on the calling thread, and the host is told so once", async () => {
  await inFolder(async (folder) => {
    const told: unknown[] = [];
    const images = await createNodePiImages({ workerFile: join(folder, "no-worker-here.js"), onFallback: (cause) => told.push(cause) });
    expect((await images.prepare(WIDE, "image/png", DEFAULT_IMAGE_LIMITS))?.resized?.to).toEqual({ width: 2000, height: 1 });
    expect((await images.prepare(WIDE, "image/png", DEFAULT_IMAGE_LIMITS))?.resized?.to).toEqual({ width: 2000, height: 1 });
    expect(told).toHaveLength(1);
  });
});

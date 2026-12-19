// PLAN §§2,7 W4. Standalone or bundled worker entry for Pi Images WASM
// and Pi Durable's native fitting policy.
import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import { createPiImages } from "@earendil-works/pi-durable/images/pi-images";
import { compileImages } from "@earendil-works/pi-images";
import type { ImageRequest } from "./processor.ts";

const { bytes, mimeType, limits, wasm } = workerData as ImageRequest;
const module = await compileImages(await readFile(wasm.startsWith("file:") ? new URL(wasm) : wasm));
parentPort!.postMessage(await createPiImages(module).prepare(bytes, mimeType, limits));

// src/tools/images/worker.ts
import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";

// ../../node_modules/@earendil-works/pi-images/dist/index.js
function compileImages(bytes) {
  return WebAssembly.compile(bytes);
}
async function openImageJob(module) {
  const instance = await WebAssembly.instantiate(module, {});
  return new Job(instance.exports);
}

class Job {
  #exports;
  #memoryBytes;
  constructor(exports) {
    this.#exports = exports;
    this.#memoryBytes = exports.memory.buffer.byteLength;
  }
  get memoryBytes() {
    return this.#exports?.memory.buffer.byteLength ?? this.#memoryBytes;
  }
  check(bytes) {
    return this.#run((x) => this.#withInput(x, bytes, (pointer) => x.check(pointer, bytes.length) === 0 ? { width: x.source_width(), height: x.source_height() } : undefined));
  }
  fit(bytes, maxWidth, maxHeight, orientation) {
    return this.#run((x) => this.#withInput(x, bytes, (pointer) => x.fit(pointer, bytes.length, maxWidth, maxHeight, orientation) === 0 ? {
      from: { width: x.source_width(), height: x.source_height() },
      width: x.image_width(),
      height: x.image_height()
    } : undefined));
  }
  shrink(size) {
    this.#run((x) => x.shrink(size.width, size.height));
  }
  png() {
    return this.#run((x) => output(x, x.encode_png()));
  }
  jpeg(quality) {
    return this.#run((x) => output(x, x.encode_jpeg(quality)));
  }
  close() {
    if (this.#exports !== undefined)
      this.#memoryBytes = this.#exports.memory.buffer.byteLength;
    this.#exports = undefined;
  }
  #run(work) {
    const exports = this.#exports;
    if (exports === undefined)
      throw new Error("The image job is closed");
    try {
      return work(exports);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  #withInput(exports, bytes, use) {
    exports.release();
    const pointer = exports.alloc(bytes.length);
    new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
    const result = use(pointer);
    exports.dealloc(pointer, bytes.length);
    return result;
  }
}
function output(exports, length) {
  return length < 0 ? undefined : new Uint8Array(exports.memory.buffer, exports.output_ptr(), length);
}

// ../../node_modules/@earendil-works/pi-durable/dist/tools/image.js
var PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
var BLOCK_BYTES = 64 * 1024;
function detectSupportedImageMimeType(buffer) {
  if (startsWith(buffer, [255, 216, 255]))
    return buffer[3] === 247 ? undefined : "image/jpeg";
  if (startsWith(buffer, PNG_SIGNATURE))
    return isPng(buffer) && !isAnimatedPng(buffer) ? "image/png" : undefined;
  if (startsWithAscii(buffer, 0, "GIF87a") || startsWithAscii(buffer, 0, "GIF89a"))
    return "image/gif";
  if (startsWithAscii(buffer, 0, "RIFF") && startsWithAscii(buffer, 8, "WEBP"))
    return "image/webp";
  if (startsWithAscii(buffer, 0, "BM") && isBmp(buffer))
    return "image/bmp";
  return;
}
function isPng(buffer) {
  return buffer.length >= 16 && readUint32BE(buffer, PNG_SIGNATURE.length) === 13 && startsWithAscii(buffer, 12, "IHDR");
}
function isAnimatedPng(buffer) {
  let offset = PNG_SIGNATURE.length;
  while (offset + 8 <= buffer.length) {
    const chunkLength = readUint32BE(buffer, offset);
    const chunkTypeOffset = offset + 4;
    if (startsWithAscii(buffer, chunkTypeOffset, "acTL"))
      return true;
    if (startsWithAscii(buffer, chunkTypeOffset, "IDAT"))
      return false;
    const nextOffset = offset + 8 + chunkLength + 4;
    if (nextOffset <= offset || nextOffset > buffer.length)
      return false;
    offset = nextOffset;
  }
  return false;
}
function imageDimensions(bytes, mimeType) {
  switch (mimeType) {
    case "image/png":
      return bytes.length < 24 ? undefined : { width: readUint32BE(bytes, 16), height: readUint32BE(bytes, 20) };
    case "image/gif":
      return bytes.length < 10 ? undefined : { width: readUint16LE(bytes, 6), height: readUint16LE(bytes, 8) };
    case "image/webp":
      if (bytes.length < 30)
        return;
      if (startsWithAscii(bytes, 12, "VP8 "))
        return { width: readUint16LE(bytes, 26) & 16383, height: readUint16LE(bytes, 28) & 16383 };
      if (startsWithAscii(bytes, 12, "VP8L")) {
        const bits = readUint32LE(bytes, 21);
        return { width: (bits & 16383) + 1, height: (bits >>> 14 & 16383) + 1 };
      }
      if (startsWithAscii(bytes, 12, "VP8X")) {
        const uint24 = (offset) => readUint16LE(bytes, offset) + ((bytes[offset + 2] ?? 0) << 16);
        return { width: uint24(24) + 1, height: uint24(27) + 1 };
      }
      return;
    case "image/jpeg":
      for (let offset = 2;offset + 9 <= bytes.length; ) {
        if (bytes[offset] !== 255)
          return;
        const marker = bytes[offset + 1];
        if (marker === 255) {
          offset++;
          continue;
        }
        if (marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204) {
          return { width: readUint16BE(bytes, offset + 7), height: readUint16BE(bytes, offset + 5) };
        }
        offset += 2 + readUint16BE(bytes, offset + 2);
      }
      return;
    default:
      return;
  }
}
function isBmp(buffer) {
  if (buffer.length < 26)
    return false;
  const declaredFileSize = readUint32LE(buffer, 2);
  const pixelDataOffset = readUint32LE(buffer, 10);
  const dibHeaderSize = readUint32LE(buffer, 14);
  if (declaredFileSize !== 0 && declaredFileSize < 26)
    return false;
  if (pixelDataOffset < 14 + dibHeaderSize)
    return false;
  if (declaredFileSize !== 0 && pixelDataOffset >= declaredFileSize)
    return false;
  let colorPlanes;
  let bitsPerPixel;
  if (dibHeaderSize === 12) {
    colorPlanes = readUint16LE(buffer, 22);
    bitsPerPixel = readUint16LE(buffer, 24);
  } else if (dibHeaderSize >= 40 && dibHeaderSize <= 124) {
    if (buffer.length < 30)
      return false;
    colorPlanes = readUint16LE(buffer, 26);
    bitsPerPixel = readUint16LE(buffer, 28);
  } else {
    return false;
  }
  return colorPlanes === 1 && [1, 4, 8, 16, 24, 32].includes(bitsPerPixel);
}
function readUint16LE(buffer, offset) {
  return (buffer[offset] ?? 0) + ((buffer[offset + 1] ?? 0) << 8);
}
function readUint16BE(buffer, offset) {
  return ((buffer[offset] ?? 0) << 8) + (buffer[offset + 1] ?? 0);
}
function readUint32BE(buffer, offset) {
  return (buffer[offset] ?? 0) * 16777216 + ((buffer[offset + 1] ?? 0) << 16) + ((buffer[offset + 2] ?? 0) << 8) + (buffer[offset + 3] ?? 0);
}
function readUint32LE(buffer, offset) {
  return (buffer[offset] ?? 0) + ((buffer[offset + 1] ?? 0) << 8) + ((buffer[offset + 2] ?? 0) << 16) + (buffer[offset + 3] ?? 0) * 16777216;
}
function startsWith(buffer, bytes) {
  if (buffer.length < bytes.length)
    return false;
  return bytes.every((byte, index) => buffer[index] === byte);
}
function startsWithAscii(buffer, offset, text) {
  if (buffer.length < offset + text.length)
    return false;
  for (let index = 0;index < text.length; index++) {
    if (buffer[offset + index] !== text.charCodeAt(index))
      return false;
  }
  return true;
}

// ../../node_modules/@earendil-works/pi-durable/dist/tools/image-processor.js
var DEFAULT_IMAGE_LIMITS = { maxWidth: 2000, maxHeight: 2000, maxBytes: 4.5 * 1024 * 1024 };
var INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
function toBase64(bytes) {
  const parts = [];
  for (let i = 0;i < bytes.length; i += 8192) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
  }
  return btoa(parts.join(""));
}
function base64Length(byteLength) {
  return Math.ceil(byteLength / 3) * 4;
}

// ../../node_modules/@earendil-works/pi-durable/dist/images/encode.js
var JPEG_QUALITIES = [80, 70, 55, 40];
function mayReturnAsIs(bytes, mimeType, orientation, limits) {
  return INLINE_IMAGE_TYPES.has(mimeType) && detectSupportedImageMimeType(bytes) === mimeType && orientation === 1 && base64Length(bytes.byteLength) <= limits.maxBytes;
}
function withinLimits(size, limits) {
  return size.width <= limits.maxWidth && size.height <= limits.maxHeight;
}
function encodeToFit(encoder, from, first, mimeType, maxBytes) {
  const jpegFirst = mimeType === "image/jpeg";
  for (let size = first;; size = smaller(size)) {
    if (size !== first)
      encoder.shrink(size);
    const encoded = encodeWithin(encoder, maxBytes, jpegFirst);
    if (encoded !== undefined) {
      const resized = size.width === from.width && size.height === from.height ? {} : { resized: { from, to: size } };
      const converted = encoded.mimeType === mimeType ? {} : { convertedFrom: mimeType };
      return { ...encoded, ...converted, ...resized };
    }
    if (size.width === 1 && size.height === 1)
      return;
  }
}
function smaller(size) {
  return { width: Math.max(1, Math.floor(size.width * 0.75)), height: Math.max(1, Math.floor(size.height * 0.75)) };
}
function encodeWithin(encoder, maxBytes, jpegFirst) {
  const png = { mimeType: "image/png", encode: () => encoder.png() };
  const jpegs = JPEG_QUALITIES.map((quality) => ({ mimeType: "image/jpeg", encode: () => encoder.jpeg(quality) }));
  for (const candidate of jpegFirst ? [...jpegs, png] : [png, ...jpegs]) {
    const bytes = candidate.encode();
    if (bytes !== undefined && base64Length(bytes.byteLength) <= maxBytes) {
      return { data: toBase64(bytes), mimeType: candidate.mimeType };
    }
  }
  return;
}

// ../../node_modules/@earendil-works/pi-durable/dist/images/exif.js
function exifOrientation(bytes) {
  const tiff = tiffStart(bytes);
  if (tiff < 0 || tiff + 8 > bytes.length)
    return 1;
  const little = bytes[tiff] === 73 && bytes[tiff + 1] === 73;
  const u16 = (at) => little ? bytes[at] | bytes[at + 1] << 8 : bytes[at] << 8 | bytes[at + 1];
  const u32 = (at) => little ? (bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16 | bytes[at + 3] << 24) >>> 0 : (bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0;
  const directory = tiff + u32(tiff + 4);
  if (directory + 2 > bytes.length)
    return 1;
  const entries = u16(directory);
  for (let index = 0;index < entries; index++) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > bytes.length)
      return 1;
    if (u16(entry) === 274) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}
function tiffStart(bytes) {
  if (bytes[0] === 255 && bytes[1] === 216) {
    for (let offset = 2;offset + 4 <= bytes.length; ) {
      if (bytes[offset] !== 255)
        return -1;
      const marker = bytes[offset + 1];
      if (marker === 255) {
        offset++;
        continue;
      }
      if (marker === 225 && isExifHeader(bytes, offset + 4))
        return offset + 10;
      offset += 2 + (bytes[offset + 2] << 8 | bytes[offset + 3]);
    }
    return -1;
  }
  if (ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP")) {
    for (let offset = 12;offset + 8 <= bytes.length; ) {
      const size = (bytes[offset + 4] | bytes[offset + 5] << 8 | bytes[offset + 6] << 16 | bytes[offset + 7] << 24) >>> 0;
      if (ascii(bytes, offset, "EXIF"))
        return isExifHeader(bytes, offset + 8) ? offset + 14 : offset + 8;
      offset += 8 + size + size % 2;
    }
  }
  return -1;
}
function isExifHeader(bytes, offset) {
  return ascii(bytes, offset, "Exif") && bytes[offset + 4] === 0 && bytes[offset + 5] === 0;
}
function ascii(bytes, offset, text) {
  for (let index = 0;index < text.length; index++) {
    if (bytes[offset + index] !== text.charCodeAt(index))
      return false;
  }
  return true;
}

// ../../node_modules/@earendil-works/pi-durable/dist/images/pi-images/processor.js
var DEFAULT_IDLE_MS = 1000;

class PiImages {
  #module;
  #lifetime;
  #job;
  #active = 0;
  #drop;
  #onDropped;
  constructor(module, lifetime, onDropped) {
    this.#module = module;
    this.#lifetime = lifetime;
    this.#onDropped = onDropped;
  }
  async prepare(bytes, mimeType, limits) {
    this.#active++;
    clearTimeout(this.#drop);
    try {
      let job;
      for (;; ) {
        this.#job ??= Promise.resolve(this.#module).then(openImageJob);
        const opening = this.#job;
        job = await this.#opened(opening);
        if (this.#job === opening)
          break;
      }
      try {
        return prepare(job, bytes, mimeType, limits);
      } catch (error) {
        this.#job = undefined;
        job.close();
        if (this.#onDropped !== undefined)
          setTimeout(this.#onDropped, 0);
        if (error instanceof WebAssembly.RuntimeError)
          return;
        throw error;
      }
    } finally {
      this.#active--;
      if (this.#active === 0)
        this.#scheduleDrop();
    }
  }
  async#opened(opening) {
    try {
      return await opening;
    } catch (error) {
      if (this.#job === opening)
        this.#job = undefined;
      throw error;
    }
  }
  #scheduleDrop() {
    const job = this.#job;
    if (job === undefined || this.#lifetime.kind === "thread")
      return;
    this.#drop = setTimeout(() => {
      this.#job = undefined;
      job.then((dropped) => {
        dropped.close();
        this.#onDropped?.();
      });
    }, this.#lifetime.ms);
    this.#drop.unref?.();
  }
}
function prepare(job, bytes, mimeType, limits) {
  const orientation = exifOrientation(bytes);
  if (mayReturnAsIs(bytes, mimeType, orientation, limits)) {
    const declared = imageDimensions(bytes, mimeType);
    if (declared === undefined || withinLimits(declared, limits)) {
      const stored = job.check(bytes);
      if (stored === undefined)
        return;
      if (withinLimits(stored, limits))
        return { data: toBase64(bytes), mimeType };
    }
  }
  const fitted = job.fit(bytes, limits.maxWidth, limits.maxHeight, orientation);
  if (fitted === undefined)
    return;
  const size = { width: fitted.width, height: fitted.height };
  return encodeToFit(job, fitted.from, size, mimeType, limits.maxBytes);
}

// ../../node_modules/@earendil-works/pi-durable/dist/images/pi-images/index.js
function createPiImages(module, options = {}) {
  return new PiImages(module, { kind: "idle", ms: options.idleMs ?? DEFAULT_IDLE_MS }, options.onDropped);
}

// src/tools/images/worker.ts
var { bytes, mimeType, limits, wasm } = workerData;
var module = await compileImages(await readFile(wasm.startsWith("file:") ? new URL(wasm) : wasm));
parentPort.postMessage(await createPiImages(module).prepare(bytes, mimeType, limits));

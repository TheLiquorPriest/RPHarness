// What the kit's cases share: the ports under test, the seed they hold, the place they keep their
// state, and a few measures the cases take (hashes, a picture of every file in the view).

import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { type HostDisk, hostDisk, machineEnv } from "../../hosts/disk";
import type { Environment, FileHit, FilesPort, Found, Layer, LayerLevel, PromptMessage, Refused, Scope } from "../../contract/index";
import type { KitGives } from "./play";
import type { KitSeed } from "./seed";

/** A host made for the kit. */
export interface KitHost {
  env: Environment;
  /** Ends the host: everything it keeps is written, so a new host over the same place sees it. */
  close(): Promise<void>;
  /** What the host is told of the turns the kit plays, where it keeps them for its `chat.line`. */
  plays?: KitPlays;
}

/** What the host is told of the turns the kit plays, as its chat application would tell it. */
export interface KitPlays {
  /** A turn the kit is about to play, with the prompt the chat application sent: the host holds it as made after `parent` (the turn its request follows; none for the chat's first), so that its `chat.line` places it there. */
  turn(scope: Scope & { turn: string }, prompt: PromptMessage[], parent?: string): Promise<void>;
  /** A turn that left the path (a swipe): the host holds it so, as its chat application would. The kit tells the harness itself (`Harness.turnLeft`). */
  left(scope: Scope & { turn: string }): Promise<void>;
}

/**
 * Makes a host over `place`, an empty folder the kit made, holding `seed`. Everything the host
 * keeps for it lives under `place`. Called again with the same place, it opens what is there.
 */
export type KitFactory = (seed: KitSeed, place: string) => Promise<KitHost>;

/** The areas of the kit, in the order a whole host runs them. Each is named for the one port of `Environment` it runs against. */
export const KIT_AREAS = ["files", "chat", "lore", "prompt", "facts", "tools", "store", "trace", "models", "durable"] as const;

export type KitArea = (typeof KIT_AREAS)[number];

/** The one port an area runs against (`{ lore: LorePort }` for `lore`), and how to end it. */
export type KitPorts<A extends KitArea> = Pick<Environment, A> & {
  /** Ends the port: everything it keeps is written, so one made again over the same place sees it. */
  close(): Promise<void>;
};

/**
 * Makes the port one area runs against over `place`, an empty folder the kit made, holding the
 * parts of `seed` that area reads (`seed.ts` says which). Everything the port keeps lives under
 * `place`. Called again with the same place, it opens what is there.
 */
export type KitPartFactory<A extends KitArea> = (seed: KitSeed, place: string) => Promise<KitPorts<A>>;

/** What the cases of the areas `A` read once their ports are made. */
export interface KitContext<A extends KitArea> {
  seed: KitSeed;
  scope: Scope & { turn: string };
  /** The folder the ports keep everything under. */
  place: string;
  env: Pick<Environment, A>;
  /** Makes the ports again, over another place: for the cases that open a second instance. */
  make: KitPartFactory<A>;
  /** What the host gives of the optional ports the kit asks of it (`KitGives`); a case that needs one it does not declare is not asked. */
  gives: KitGives;
}

/** A user the kit's host does not serve, for the cases that put another user against it. */
export const KIT_OTHER_USER = "kit-other-user";

/**
 * A call made for another user's scope: what it gave, or undefined when the host refused that scope
 * outright, as a host that serves one user only may.
 */
export async function unlessRefused<T>(call: Promise<T>): Promise<T | undefined> {
  try {
    return await call;
  } catch {
    return undefined;
  }
}

/** SHA-256 of a text's UTF-8, or of bytes as they are, lower-case hex. */
export function sha256(data: string | Uint8Array): string {
  return typeof data === "string" ? createHash("sha256").update(data, "utf8").digest("hex") : createHash("sha256").update(data).digest("hex");
}

/** The layout's hash of a text: the first 32 hex digits of its SHA-256. */
export function layoutHash(text: string): string {
  return sha256(text).slice(0, 32);
}

/** A level's mount, from the host's layers. */
export function mountOf(layers: readonly Layer[], level: LayerLevel): string {
  const layer = layers.find((l) => l.level === level);
  if (layer === undefined) throw new Error(`The host has no ${level} level.`);
  return layer.mount;
}

/** What `find` found, whole: a refusal throws. */
export function foundOf(found: Found | Refused): Found {
  if (found.status === "refused") throw new Error(`find was refused (${found.reason}) at ${found.path}.`);
  return found;
}

/** Whether `find` gave hits rather than a refusal. */
export function hitsOf(found: Found | Refused): FileHit[] {
  return foundOf(found).hits;
}

/** Every file in the view, at every level, with its hash: what a refused write must leave as it was. */
export async function viewPicture(files: FilesPort, scope: Scope): Promise<Record<string, string>> {
  const picture: Record<string, string> = {};
  for (const layer of await files.layers(scope)) {
    for (const hit of hitsOf(await files.find(scope, { by: "glob", pattern: "**/*", path: layer.mount, limit: 10_000 }))) {
      if (hit.type !== "file") continue;
      const read = await files.read(scope, hit.path);
      picture[hit.path] = read.status === "read" ? read.hash : read.status;
    }
  }
  return picture;
}

/** Every path under a folder whose last part is `name`, at any depth, links passed over, looked at through `disk` (Pi's environment of this machine). */
export async function pathsNamed(folder: string, name: string, disk: HostDisk = hostDisk(machineEnv(), { flushFolders: false })): Promise<string[]> {
  const out: string[] = [];
  for (const d of (await disk.list(folder).catch(() => undefined)) ?? []) {
    const at = join(folder, d.name);
    if (d.name === name) out.push(at);
    if (d.kind === "directory") out.push(...(await pathsNamed(at, name, disk)));
  }
  return out;
}

/**
 * Where a file named `name` landed that a host should never have written: anywhere under `place`,
 * where the host keeps everything, or right beside `place` or any folder above it, where a path
 * that climbed out of the view would put it. A look at the disk itself, past the host's ports, is
 * what this case is about, since a host's ports see nothing outside its view: it is made through
 * Pi's environment of this machine, where the kit's places are.
 */
export async function landed(place: string, name: string): Promise<string[]> {
  const disk = hostDisk(machineEnv(), { flushFolders: false });
  const out = await pathsNamed(place, name, disk);
  for (let folder = dirname(place); ; folder = dirname(folder)) {
    const at = join(folder, name);
    if ((await disk.info(at).catch(() => undefined)) !== undefined) out.push(at);
    if (dirname(folder) === folder) break;
  }
  return out;
}

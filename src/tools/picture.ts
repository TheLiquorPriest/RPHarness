// The tool that draws a picture (`picture_draw`, 4.106): on the connection and the model the user
// named for pictures, through the model layer's `draw`, which makes and tells each try. The picture
// is the record of a paid call, so the harness keeps it, not the agent: in the turn's `output/`, under
// the folder `pictures.folder` names, else in the session's folder, and only where neither takes it
// is it lost, which is said. Its cost is counted where the agent's calls are (`LoopToolCtx.spend`),
// recorded on the agent's trace (`picture_drawn`, `picture_failed`), and kept in Pi's ledger of the
// agent's conversation under the connection and model that drew it (`LoopToolCtx.pictured`). Where the agent may see it and its model takes pictures, it follows the answer, made
// ready for that model by the harness's one picture processor (`Images`).
//
// Every word is a file's: the tool's own (`.tools/picture_draw.md`), the request it is laid into
// (`.prompts/picture-request.md`; none, and the agent's words go alone), its answers and its live
// view (`.prompts/picture-answers.md`), and for a path in `from`, the file tools' lines.
import { randomBytes } from "node:crypto";
import { imageLimits } from "@earendil-works/pi-durable/tools";
import type { AgentRef, DrawAsk, Drawn, DrawFailure, FilesPort, JsonValue, Log, PictureKept, RunAs, RunScope, ToolContent, TraceEvent, Usage } from "../contract";
import { DRAW_FAMILY, DRAW_TOOL, type Guidance, type LinesPart } from "../files/api";
import type { Images } from "../harness/images";
import { addUsage, emptyUsage, usageSince } from "../loop/budget";
import type { LoopToolCtx, LoopToolResult } from "../loop/types";
import type { DrawCall, DrawEvent } from "../model/draw";
import { sessionKey } from "../model/call";
import { durationWords } from "../model/words";
import { fileNamed, reachOf, refusal } from "./files";
import { answer, argumentsOf, fieldsOf, type OwnTool, text, type ToolText, type Words } from "./kit";

/** The part the agent's words are laid into, and the part of the tool's answers. */
export const PICTURE_REQUEST = "picture-request";
export const PICTURE_ANSWERS = "picture-answers";

/** A file's name is held under the most a disk takes in one name (255 bytes), with room for its tail and its ending. */
const NAME_MOST = 200;

/** The ending of a picture's file by the type it was drawn as; one of no other is its subtype's first word. */
const ENDINGS: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

/** What a run draws and reads pictures with: the model layer's draw, and the harness's one picture processor. */
export interface PictureMeans {
  draw(ask: DrawAsk, call: DrawCall, signal?: AbortSignal): Promise<Drawn>;
  images: Images;
}

/** Whether a run holds the tool: where the user names both a connection and a model for pictures, at the levels every chat shares. */
export function picturesNamed(set: { connection?: string; model?: string }): boolean {
  return set.connection !== undefined && set.model !== undefined;
}

export interface PictureToolDeps {
  files: FilesPort;
  guidance: Pick<Guidance, "part" | "definition">;
  /** The calling agent's scenario (`RunAs`), for resolving scenario-specific `draw` permissions. */
  runOf?(agent: AgentRef): RunAs | undefined;
  text: ToolText | undefined;
  /** The tool answers' lines (`tool-notices`): a limit spent, and a path in `from` missing, a folder or refused. */
  notices: Words;
  /** `pictures.folder`, `pictures.seen`, and the most a picture to draw from is sent at (`pictures.fromMaxSide`, `pictures.fromMaxBytes`; none, no most). */
  pictures: { folder: string; seen: boolean; fromMaxSide?: number; fromMaxBytes?: number };
  means: PictureMeans;
  /** Whether the run's reply is still to go out: false once it has; none (or no such means), the run has no reply. */
  replyOpen?(): boolean | undefined;
  /** A picture to go with the reply, by its path and the agent that drew it: true, it goes; false, the reply went out while it was drawn; none (or no such means), the run has no reply. */
  withReply?(path: string, agent: string): boolean | undefined;
  /** The host's `TurnEvents.picture`. */
  kept?(scope: RunScope, picture: PictureKept): Promise<void>;
  log: Log;
  now(): number;
}

/** A name held to letters, digits and hyphens; empty where nothing of it is. */
export function cleanName(name: string): string {
  return name
    .replace(/[^A-Za-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, NAME_MOST)
    .replace(/-$/, "");
}

function endingOf(mimeType: string): string {
  return ENDINGS[mimeType] ?? (/^image\/([a-z0-9]+)/i.exec(mimeType)?.[1]?.toLowerCase() ?? "img");
}

/** A folder named by a setting, as a place under another: no slash at either end, then one. */
function folderOf(folder: string): string {
  const clean = folder.trim().replace(/^\/+|\/+$/g, "");
  return clean === "" ? "" : `${clean}/`;
}

/** What a failure says in its line: its own data, and the kind of a provider's failure as `is`. */
function failureFields(failure: DrawFailure): Record<string, JsonValue> {
  const fields: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(failure)) if (key !== "code" && key !== "kind" && value !== undefined) fields[key] = value as JsonValue;
  if (failure.code === "failed") fields["is"] = { [failure.kind]: true };
  return fields;
}

/** An answer of the lines given, each on a line of its own, those the files give no words for left out. */
function joinedAnswer(lines: readonly (string | undefined)[]): LoopToolResult {
  const said = lines.filter((line): line is string => line !== undefined && line !== "");
  return { content: said.length > 0 ? [{ type: "text", text: said.join("\n") }] : [] };
}

/** The most base64 Pi's processor may make of a picture that may be at most `bytes` bytes: the base64 of every whole three bytes, so that what it gives back is never over them. */
function base64Within(bytes: number): number {
  return 4 * Math.floor(bytes / 3);
}

export function pictureDraw(deps: PictureToolDeps): OwnTool {
  const own = deps.text;
  return {
    name: DRAW_TOOL,
    // It reads the pictures `from` names: a call of one answer after a write of one of them draws from what was written. What it draws goes to a file of a name of its own.
    touches: (args) => {
      const from = fieldsOf(args)["from"];
      return Array.isArray(from) ? from.flatMap((path) => (typeof path === "string" && path.trim() !== "" ? [fileNamed(path)] : [])) : [];
    },
    family: DRAW_FAMILY,
    tier: "external",
    right: "draw",
    description: own?.description ?? "",
    parameters: argumentsOf(
      {
        prompt: { type: "string" },
        from: { type: "array", items: { type: "string" } },
        aspect: { type: "string" },
        name: { type: "string" },
        look: { type: "boolean" },
        reply: { type: "boolean" },
      },
      ["prompt"],
      own,
    ),
    async run(args, ctx: LoopToolCtx) {
      const given = fieldsOf(args);
      const prompt = text(given, "prompt") ?? "";
      const aspect = text(given, "aspect");
      const fromPaths = Array.isArray(given["from"]) ? given["from"].filter((path): path is string => typeof path === "string") : [];
      const look = typeof given["look"] === "boolean" ? given["look"] : deps.pictures.seen;
      const askedReply = given["reply"] === true;
      // The right is asked at the call, of the caller's definition as its run reads it, before anything is sent or counted: a caller without it holds no such tool, whatever its session declared or its search reached.
      const right = (await deps.guidance.definition(ctx.agent.definition, deps.runOf?.(ctx.agent)))?.draw;
      if (right === undefined) return answer(deps.notices("not_held", { tool: DRAW_TOOL }), true);
      const answers: LinesPart | undefined = await deps.guidance.part(PICTURE_ANSWERS).then((part) => (part?.format === "lines" ? part : undefined));
      const words: Words = (name, fields) => answers?.line(name, fields);
      // A picture that cannot go with a reply is not drawn for one: the caller may not send one, the reply is already out, or the run has none. Nothing is sent or counted.
      if (askedReply && right !== "reply") return answer(words("not_with_reply"), true);
      const noReply = (): LoopToolResult | undefined => {
        if (!askedReply) return undefined;
        const open = deps.replyOpen?.();
        if (open === false) return answer(words("reply_gone"), true);
        if (open === undefined) return answer(words("no_reply"), true);
        return undefined;
      };
      const noReplyFirst = noReply();
      if (noReplyFirst !== undefined) return noReplyFirst;
      // A limit on calls or tokens already spent: nothing is drawn, as no call of the agent's would be made.
      if ((ctx.spend?.reached() ?? []).length > 0) return answer(deps.notices("not_started", { tool: DRAW_TOOL }), true);
      // Pictures to draw from are read by the processor alone: where it was not found, nothing is drawn from them.
      if (fromPaths.length > 0 && (await deps.means.images.processor()) === undefined) return answer(words("from_unread"), true);

      // The pictures to draw from, each read as bytes where the agent's files reach it, taken only as a picture of a type its bytes are, sent as it is stored where it is within the player's settings, and else made smaller, which is said.
      const from: { data: Uint8Array; mimeType: string }[] = [];
      const fitted: { path: string; to_width: number; to_height: number }[] = [];
      if (fromPaths.length > 0) {
        const reach = await reachOf(deps.files, ctx);
        const { fromMaxSide: side, fromMaxBytes: most } = deps.pictures;
        for (const path of fromPaths) {
          if (reach !== undefined && !reach.reaches(path)) return refusal(deps.notices, reach.refused(path));
          const read = await deps.files.readBytes(ctx.scope, path);
          if (read.status === "refused") return refusal(deps.notices, read);
          if (read.status === "missing") return answer(deps.notices(read.folder === true ? "folder" : "missing", { path: read.path }), true);
          const picture = await deps.means.images.check(read.data);
          if (picture === undefined) return answer(words("from_not_picture", { path: read.path }), true);
          const own = Math.max(picture.width, picture.height);
          // Past a bound: its longer side past the side, or its own bytes past the bytes. A setting at none bounds nothing.
          if ((side === undefined || own <= side) && (most === undefined || read.data.byteLength <= most)) {
            from.push({ data: read.data, mimeType: picture.mimeType });
            continue;
          }
          const prepared = await deps.means.images.prepare(read.data, picture.mimeType, { maxWidth: side ?? own, maxHeight: side ?? own, maxBytes: most !== undefined ? base64Within(most) : Number.MAX_SAFE_INTEGER });
          if (prepared === undefined) return answer(words("from_not_picture", { path: read.path }), true);
          from.push({ data: Buffer.from(prepared.data, "base64"), mimeType: prepared.mimeType });
          const to = prepared.resized?.to ?? picture;
          fitted.push({ path: read.path, to_width: to.width, to_height: to.height });
        }
      }
      // The reply is asked again just before the draw: one that went out while the pictures were read is gone, and nothing is sent.
      const noReplyNow = noReply();
      if (noReplyNow !== undefined) return noReplyNow;

      const kept = await drawKept(deps, ctx, { prompt, from, ...(aspect !== undefined ? { aspect } : {}), stem: cleanName(text(given, "name") ?? "") || cleanName(ctx.callId), reply: askedReply }, words);
      // Each picture to draw from that was sent smaller, said once the request went.
      const fittedLines = (): (string | undefined)[] => fitted.map((one) => words("from_fitted", one));
      if (kept.status === "none") return answer(words("off"), true);
      if (kept.status === "failed") return { ...joinedAnswer([words(kept.failure.code, failureFields(kept.failure)), ...(kept.sentAny ? fittedLines() : [])]), error: true };
      if (kept.status === "unkept") return { ...joinedAnswer([words("not_kept"), ...fittedLines()]), error: true };
      const { drawn, placed, out } = kept;

      // Each said to the agent, and where it may see it and its model takes pictures, handed to it made ready for that model.
      const takes = ctx.model?.input.includes("image") === true;
      const said: Record<string, JsonValue>[] = [];
      const shown: ToolContent[] = [];
      for (const picture of placed) {
        const fields: Record<string, JsonValue> = { path: picture.path, ...(picture.width !== undefined && picture.height !== undefined ? { width: picture.width, height: picture.height } : {}), ...(picture.reply ? { with_reply: true } : {}), ...(picture.elsewhere ? { elsewhere: true } : {}) };
        if (look && !takes) fields["unseen_model"] = true;
        else if (look) {
          const prepared = await deps.means.images.prepare(picture.data, picture.mimeType, imageLimits(ctx.model));
          if (prepared === undefined) fields["unseen_prepared"] = true;
          else {
            const { resized, convertedFrom } = prepared;
            fields["seen"] = true;
            if (resized !== undefined) fields["fitted"] = { from_width: resized.from.width, from_height: resized.from.height, to_width: resized.to.width, to_height: resized.to.height };
            if (convertedFrom !== undefined) fields["converted_from"] = convertedFrom;
            shown.push({ type: "image", data: prepared.data, mimeType: prepared.mimeType });
          }
        }
        said.push(fields);
      }
      const cost = drawn.usage.cost?.total;
      const lines = joinedAnswer([words("drawn", { pictures: said, ...(drawn.said !== undefined ? { said: drawn.said } : {}), ...(cost !== undefined ? { cost } : {}) }), ...out.map((path) => words("reply_out", { path })), ...fittedLines()]);
      return { content: [...lines.content, ...shown] };
    },
  };
}

/** A picture drawn and kept by the harness, as `drawKept` gives it. */
export interface PlacedPicture {
  path: string;
  data: Uint8Array;
  mimeType: string;
  elsewhere: boolean;
  width?: number;
  height?: number;
  reply: boolean;
}

/** What a draw came to (`drawKept`): drawn nothing (pictures off), failed, drawn and kept nowhere, or drawn and kept. */
export type DrawnKept =
  | { status: "none" }
  | { status: "failed"; failure: DrawFailure; sentAny: boolean }
  | { status: "unkept" }
  | { status: "kept"; drawn: Extract<Drawn, { status: "drawn" }>; placed: PlacedPicture[]; out: string[] };

/**
 * Draws for a call, and keeps what it drew (`picture_draw`'s, and a script's in code mode): the call's
 * words laid into the user's request, drawn through the model layer's `draw` on the connection and
 * model he named, counted as the call's agent's calls are (`ctx.spend`), each try and the draw on its
 * trace under the call's id, kept in Pi's ledger under the model that drew it (`ctx.pictured`), each
 * picture written as a file of the harness's, in the turn's folder for pictures, else the session's,
 * and told to the host. `reply`: each goes with the reply where it is still open.
 */
export async function drawKept(deps: PictureToolDeps, ctx: LoopToolCtx, ask: { prompt: string; from: { data: Uint8Array; mimeType: string }[]; aspect?: string; stem: string; reply: boolean }, words: Words): Promise<DrawnKept> {
  // The agent's words laid into the user's request, or alone where he has none.
  const request = await deps.guidance.part(PICTURE_REQUEST);
  const sent = request?.format === "template" ? request.render({ prompt: ask.prompt }).text.trimEnd() : ask.prompt;

  const told: Usage = emptyUsage();
  let failedTries = 0;
  const record = (event: TraceEvent): void => ctx.record?.(event);
  const tell = (event: DrawEvent): void => {
    if (event.kind === "wait") {
      record({ kind: "connection_wait", connection: event.connection, for: event.for, ...(event.ms !== undefined ? { ms: event.ms } : {}) });
      if (event.ms === undefined) {
        const line = words("waiting", { is: { [event.for]: true } });
        if (line !== undefined) ctx.onUpdate({ content: [{ type: "text", text: line }] });
      }
      return;
    }
    failedTries += 1;
    if (event.usage !== undefined) addUsage(told, event.usage);
    const { kind: _kind, ...facts } = event;
    record({ kind: "picture_failed", callId: ctx.callId, ...facts });
    if (event.retried) {
      const line = words("trying_again", { is: { [event.failure]: true }, ...((event.wait ?? 0) > 0 ? { wait: durationWords(event.wait ?? 0) } : {}), next: event.tries + 1, most: event.retries + 1 });
      if (line !== undefined) ctx.onUpdate({ content: [{ type: "text", text: line }] });
    }
  };

  const started = deps.now();
  const end = ctx.spend?.begin();
  let drawn: Drawn | undefined;
  try {
    drawn = await deps.means.draw(
      { prompt: sent, ...(ask.from.length > 0 ? { from: ask.from } : {}), ...(ask.aspect !== undefined ? { aspectRatio: ask.aspect } : {}) },
      {
        scope: ctx.scope,
        ...(ctx.scope.session !== undefined ? { sessionId: sessionKey(ctx.scope.user, ctx.scope.session) } : {}),
        ...(ctx.telemetry !== undefined ? { telemetry: ctx.telemetry } : {}),
        told: tell,
        // Kept with the agent's conversation's spend under the connection and model that drew it, never as the tool's.
        spent: (usage, model) => ctx.pictured?.(usage, model),
      },
      ctx.signal,
    );
  } finally {
    // Counted as the agent's calls are, one for each try made; none made gives its count back. A draw that threw is given what its told tries spent.
    end?.(drawn === undefined ? told : drawn.status === "drawn" ? drawn.usage : drawn.status === "failed" ? (drawn.usage ?? emptyUsage()) : emptyUsage());
  }
  const ms = deps.now() - started;

  if (drawn.status === "none") return { status: "none" };
  if (drawn.status === "failed") {
    const { failure } = drawn;
    // A provider's failure, and a request sent elsewhere, were told by their last try; any other end is recorded here, with what its tries spent that no try told.
    if (failure.code !== "failed" && failure.code !== "redirected") {
      const left = drawn.usage !== undefined ? usageSince(drawn.usage, told) : undefined;
      const where = "connection" in failure ? { connection: failure.connection, ...("model" in failure ? { model: failure.model } : {}) } : {};
      record({ kind: "picture_failed", callId: ctx.callId, ...where, failure: failure.code, tries: "tries" in failure ? failure.tries : failedTries, retries: 0, retried: false, ...("said" in failure && failure.said !== undefined ? { said: failure.said } : {}), ...(left !== undefined && left.calls > 0 ? { usage: left } : {}) });
    }
    return { status: "failed", failure, sentAny: (drawn.usage?.calls ?? 0) > 0 };
  }

  // The paid call is on record the moment it is known, before anything is written, so that a process that ends while its files are written has its cost in the trace and the day's book.
  record({ kind: "picture_drawn", callId: ctx.callId, connection: drawn.connection, model: drawn.model, pictures: drawn.pictures.length, usage: usageSince(drawn.usage, told), ms, ...(drawn.said !== undefined ? { said: drawn.said } : {}), tries: failedTries + 1 });

  // Each picture kept by the harness: in the turn's folder for pictures, else in the session's.
  const places = await deps.files.places(ctx.scope, ctx.agent);
  const folder = folderOf(deps.pictures.folder);
  const tail = randomBytes(3).toString("hex");
  const homes = [...(places.turn !== undefined ? [`${places.turn}output/${folder}`] : []), `${places.session}${folder}`];
  const kept: Omit<PlacedPicture, "reply">[] = [];
  let unkept: { pictures: number; reason: string } | undefined;
  for (const [at, picture] of drawn.pictures.entries()) {
    const name = `${ask.stem === "" ? "" : `${ask.stem}-`}${tail}${at > 0 ? `-${at + 1}` : ""}.${endingOf(picture.mimeType)}`;
    let reason = "failed";
    let path: string | undefined;
    for (const home of homes) {
      const written = await deps.files.write(ctx.scope, `${home}${name}`, { op: "bytes", data: picture.data }, "harness").catch((error: unknown) => {
        deps.log.error("A picture drawn could not be written.", { path: `${home}${name}`, error: error instanceof Error ? error.message : String(error) });
        return undefined;
      });
      if (written?.status === "written") {
        path = written.path;
        break;
      }
      reason = written === undefined ? "failed" : written.reason;
    }
    if (path === undefined) {
      unkept = { pictures: (unkept?.pictures ?? 0) + 1, reason };
      continue;
    }
    const size = await deps.means.images.size(picture.data);
    kept.push({ path, data: picture.data, mimeType: picture.mimeType, elsewhere: places.turn !== undefined && !path.startsWith(places.turn), ...(size !== undefined ? size : {}) });
  }
  // Each to go with the reply where it was asked to and the reply is still open; one whose reply went out while it was being drawn is said.
  const out: string[] = [];
  const placed: PlacedPicture[] = kept.map((picture) => {
    const goes = ask.reply ? deps.withReply?.(picture.path, ctx.agent.id) : undefined;
    if (goes === false) out.push(picture.path);
    return { ...picture, reply: goes === true };
  });
  record({ kind: "picture_kept", callId: ctx.callId, kept: placed.map(({ path, data, mimeType, width, height, reply }) => ({ path, mimeType, bytes: data.byteLength, ...(width !== undefined && height !== undefined ? { width, height } : {}), reply })), ...(unkept !== undefined ? { unkept } : {}) });
  if (placed.length === 0) {
    deps.log.error("Pictures drawn and paid for could be kept nowhere: nothing of them is left.", { pictures: unkept?.pictures ?? 0, reason: unkept?.reason ?? "failed", connection: drawn.connection, model: drawn.model });
    return { status: "unkept" };
  }
  // Each told to the host.
  for (const [at, picture] of placed.entries()) {
    const event: PictureKept = {
      by: ctx.agent,
      callId: ctx.callId,
      path: picture.path,
      mimeType: picture.mimeType,
      bytes: picture.data.byteLength,
      ...(picture.width !== undefined && picture.height !== undefined ? { width: picture.width, height: picture.height } : {}),
      connection: drawn.connection,
      model: drawn.model,
      prompt: sent,
      reply: picture.reply,
      ...(at === 0 ? { usage: drawn.usage } : {}),
    };
    await deps.kept?.(ctx.scope, event).catch((error: unknown) => deps.log.error("The host was not told of a picture kept.", { path: picture.path, error: error instanceof Error ? error.message : String(error) }));
  }
  return { status: "kept", drawn, placed, out };
}

// The tool that draws a picture (`picture_draw`, 4.106): on the connection and the model the user
// named for pictures, through the model layer's `draw`, which makes and tells each try. The picture
// is the record of a paid call, so the harness keeps it, not the agent: in the turn's `output/`, under
// the folder `pictures.folder` names, else in the session's folder, and only where neither takes it
// is it lost, which is said. Its cost is counted where the agent's calls are (`LoopToolCtx.spend`),
// recorded on the agent's trace (`picture_drawn`, `picture_failed`), and handed to Pi's ledger as the
// tool's usage. Where the agent may see it and its model takes pictures, it follows the answer, made
// ready for that model by the harness's one picture processor (`Images`).
//
// Every word is a file's: the tool's own (`.tools/picture_draw.md`), the request it is laid into
// (`.prompts/picture-request.md`; none, and the agent's words go alone), its answers and its live
// view (`.prompts/picture-answers.md`), and for a path in `from`, the file tools' lines.
import { randomBytes } from "node:crypto";
import type { Usage as PiUsage } from "@earendil-works/pi-ai";
import { DEFAULT_IMAGE_LIMITS, imageLimits } from "@earendil-works/pi-durable/tools";
import type { DrawAsk, Drawn, DrawFailure, FilesPort, JsonValue, Log, PictureKept, RunScope, ToolContent, TraceEvent, Usage } from "../contract";
import { DRAW_FAMILY, DRAW_TOOL, type Guidance, type LinesPart } from "../files/api";
import type { Images } from "../harness/images";
import { addUsage, emptyUsage, usageSince } from "../loop/budget";
import type { LoopToolCtx, LoopToolResult } from "../loop/types";
import type { DrawCall, DrawEvent } from "../model/draw";
import { sessionKey } from "../model/call";
import { durationWords } from "../model/words";
import { reachOf, refusal } from "./files";
import { answer, argumentsOf, fieldsOf, type OwnTool, text, type ToolText, type Words } from "./kit";

/** The part the agent's words are laid into, and the part of the tool's answers. */
export const PICTURE_REQUEST = "picture-request";
export const PICTURE_ANSWERS = "picture-answers";

/** A file's name is held under the most a disk takes in one name (255 bytes), with room for its tail and its ending. */
const NAME_MOST = 200;

/** The ending of a picture's file by the type it was drawn as; one of no other is its subtype's first word. */
const ENDINGS: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

/** The type a picture given in `from` is taken as by its path's ending, where the processor is not had to read its bytes. */
const BY_ENDING: Readonly<Record<string, string>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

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
  text: ToolText | undefined;
  /** The tool answers' lines (`tool-notices`): a limit spent, and a path in `from` missing, a folder or refused. */
  notices: Words;
  /** `pictures.folder` and `pictures.seen`. */
  pictures: { folder: string; seen: boolean };
  means: PictureMeans;
  /** A picture to go with the reply, by its path: true, it goes; false, the reply had already gone out; none (or no such means), the run has no reply. */
  withReply?(path: string, agent: string): boolean | undefined;
  /** The host's `TurnEvents.picture`. */
  kept?(scope: RunScope, picture: PictureKept): Promise<void>;
  log: Log;
  now(): number;
}

/** A name held to letters, digits and hyphens; empty where nothing of it is. */
function cleanName(name: string): string {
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

export function pictureDraw(deps: PictureToolDeps): OwnTool {
  const own = deps.text;
  return {
    name: DRAW_TOOL,
    family: DRAW_FAMILY,
    tier: "external",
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
      const right = (await deps.guidance.definition(ctx.agent.definition))?.draw;
      if (right === undefined) return answer(deps.notices("not_held", { tool: DRAW_TOOL }), true);
      // A limit on calls or tokens already spent: nothing is drawn, as no call of the agent's would be made.
      if ((ctx.spend?.reached() ?? []).length > 0) return answer(deps.notices("not_started", { tool: DRAW_TOOL }), true);
      const answers: LinesPart | undefined = await deps.guidance.part(PICTURE_ANSWERS).then((part) => (part?.format === "lines" ? part : undefined));
      const words: Words = (name, fields) => answers?.line(name, fields);

      // The pictures to draw from, each read as bytes where the agent's files reach it, and taken only as a picture.
      const from: { data: Uint8Array; mimeType: string }[] = [];
      if (fromPaths.length > 0) {
        const reach = await reachOf(deps.files, ctx);
        for (const path of fromPaths) {
          if (reach !== undefined && !reach.reaches(path)) return refusal(deps.notices, reach.refused(path));
          const read = await deps.files.readBytes(ctx.scope, path);
          if (read.status === "refused") return refusal(deps.notices, read);
          if (read.status === "missing") return answer(deps.notices(read.folder === true ? "folder" : "missing", { path: read.path }), true);
          const byEnding = BY_ENDING[read.path.split(".").at(-1)?.toLowerCase() ?? ""];
          const prepared = await deps.means.images.prepare(read.data, byEnding ?? "image/png", DEFAULT_IMAGE_LIMITS);
          // With no processor its bytes cannot be read: a path that ends as a picture is sent as that, unread.
          if (prepared !== undefined) from.push({ data: Buffer.from(prepared.data, "base64"), mimeType: prepared.mimeType });
          else if ((await deps.means.images.processor()) === undefined && byEnding !== undefined) from.push({ data: read.data, mimeType: byEnding });
          else return answer(words("from_not_picture", { path: read.path }), true);
        }
      }

      // The agent's words laid into the user's request, or alone where he has none.
      const request = await deps.guidance.part(PICTURE_REQUEST);
      const sent = request?.format === "template" ? request.render({ prompt }).text.trimEnd() : prompt;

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

      let piUsage: PiUsage | undefined;
      const started = deps.now();
      const end = ctx.spend?.begin();
      let drawn: Drawn | undefined;
      try {
        drawn = await deps.means.draw(
          { prompt: sent, ...(from.length > 0 ? { from } : {}), ...(aspect !== undefined ? { aspectRatio: aspect } : {}) },
          {
            scope: ctx.scope,
            ...(ctx.scope.session !== undefined ? { sessionId: sessionKey(ctx.scope.user, ctx.scope.session) } : {}),
            told: tell,
            spent: (usage) => {
              piUsage = usage;
            },
          },
          ctx.signal,
        );
      } finally {
        // Counted as the agent's calls are, one for each try made; none made gives its count back.
        end?.(drawn?.status === "drawn" ? drawn.usage : drawn?.status === "failed" ? (drawn.usage ?? emptyUsage()) : emptyUsage());
      }
      const ms = deps.now() - started;
      // What the call spent goes to Pi's ledger with the answer, whatever it is.
      const spent = (result: LoopToolResult): LoopToolResult => (piUsage !== undefined ? { ...result, usage: piUsage } : result);

      if (drawn.status === "none") return answer(words("off"), true);
      if (drawn.status === "failed") {
        const { failure } = drawn;
        // A provider's failure, and a request sent elsewhere, were told by their last try; any other end is recorded here, with what its tries spent that no try told.
        if (failure.code !== "failed" && failure.code !== "redirected") {
          const left = drawn.usage !== undefined ? usageSince(drawn.usage, told) : undefined;
          const where = "connection" in failure ? { connection: failure.connection, ...("model" in failure ? { model: failure.model } : {}) } : {};
          record({ kind: "picture_failed", callId: ctx.callId, ...where, failure: failure.code, tries: "tries" in failure ? failure.tries : failedTries, retries: 0, retried: false, ...("said" in failure && failure.said !== undefined ? { said: failure.said } : {}), ...(left !== undefined && left.calls > 0 ? { usage: left } : {}) });
        }
        return spent(answer(words(failure.code, failureFields(failure)), true));
      }

      // Each picture kept by the harness: in the turn's folder for pictures, else in the session's.
      const places = await deps.files.places(ctx.scope, ctx.agent);
      const folder = folderOf(deps.pictures.folder);
      const stem = cleanName(text(given, "name") ?? "") || cleanName(ctx.callId);
      const tail = randomBytes(3).toString("hex");
      const homes = [...(places.turn !== undefined ? [`${places.turn}output/${folder}`] : []), `${places.session}${folder}`];
      const kept: { path: string; data: Uint8Array; mimeType: string; elsewhere: boolean; width?: number; height?: number }[] = [];
      let unkept: { pictures: number; reason: string } | undefined;
      for (const [at, picture] of drawn.pictures.entries()) {
        const name = `${stem === "" ? "" : `${stem}-`}${tail}${at > 0 ? `-${at + 1}` : ""}.${endingOf(picture.mimeType)}`;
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
      record({
        kind: "picture_drawn",
        callId: ctx.callId,
        connection: drawn.connection,
        model: drawn.model,
        kept: kept.map(({ path, data, mimeType, width, height }) => ({ path, mimeType, bytes: data.byteLength, ...(width !== undefined && height !== undefined ? { width, height } : {}) })),
        ...(unkept !== undefined ? { unkept } : {}),
        usage: usageSince(drawn.usage, told),
        ms,
        ...(drawn.said !== undefined ? { said: drawn.said } : {}),
        tries: failedTries + 1,
      });
      if (kept.length === 0) {
        deps.log.error("Pictures drawn and paid for could be kept nowhere: nothing of them is left.", { pictures: unkept?.pictures ?? 0, reason: unkept?.reason ?? "failed", connection: drawn.connection, model: drawn.model });
        return spent(answer(words("not_kept"), true));
      }

      // Each told to the host, said to the agent, and where it may see it and its model takes pictures, handed to it made ready for that model.
      const takes = ctx.model?.input.includes("image") === true;
      const said: Record<string, JsonValue>[] = [];
      const shown: ToolContent[] = [];
      // The pictures asked to go with the reply that do not: the caller may not send one, or the reply had already gone out.
      const unsent: { line: "not_with_reply" | "reply_out"; path: string }[] = [];
      for (const [at, picture] of kept.entries()) {
        const goes = askedReply && right === "reply" ? deps.withReply?.(picture.path, ctx.agent.id) : undefined;
        const withReply = goes === true;
        if (askedReply && right !== "reply") unsent.push({ line: "not_with_reply", path: picture.path });
        else if (goes === false) unsent.push({ line: "reply_out", path: picture.path });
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
          reply: withReply,
          ...(at === 0 ? { usage: drawn.usage } : {}),
        };
        await deps.kept?.(ctx.scope, event).catch((error: unknown) => deps.log.error("The host was not told of a picture kept.", { path: picture.path, error: error instanceof Error ? error.message : String(error) }));
        const fields: Record<string, JsonValue> = { path: picture.path, ...(picture.width !== undefined && picture.height !== undefined ? { width: picture.width, height: picture.height } : {}), ...(withReply ? { with_reply: true } : {}), ...(picture.elsewhere ? { elsewhere: true } : {}) };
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
      const lines = [words("drawn", { pictures: said, ...(drawn.said !== undefined ? { said: drawn.said } : {}), ...(cost !== undefined ? { cost } : {}) }), ...unsent.map(({ line, path }) => words(line, { path }))].filter((line): line is string => line !== undefined && line !== "");
      return spent({ content: [...(lines.length > 0 ? [{ type: "text" as const, text: lines.join("\n") }] : []), ...shown] });
    },
  };
}

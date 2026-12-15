// §4.91 and §5.recovery. Project at the last boundary before the port and watchers.
// The gate, Pi tool task and protected approval still see the exact input and result.
import type { JsonValue } from "../contract/json";
import type { CallPermission, CallRefusal, TraceEvent } from "../contract/trace";
import type { ToolResult } from "../contract/tools";
import type { LoopTool } from "./types";

export function privateTool(name: string, tool?: LoopTool): boolean {
  return name === "web_fetch" || name === "web_search" || name === "bash" || name === "codemode" ||
    tool?.tier === "external" || !!tool?.switchable;
}

function permission(value: CallPermission): CallPermission {
  return { lane: value.lane, setting: value.setting, ...(value.answer ? { answer: value.answer.go ? { go: true } : { go: false } } : {}) };
}

function reason(value: CallRefusal): CallRefusal {
  switch (value.by) {
    case "switch": return { by: value.by, state: value.state, thing: { kind: value.thing.kind, name: value.thing.name, target: "" } };
    case "declined": return { by: value.by, lane: value.lane };
    case "unasked": return { by: value.by, error: "" };
    case "hook": return { by: value.by, hook: value.hook, reason: "" };
    default: return value;
  }
}

function status(value: ToolResult): ToolResult {
  return value.error ? { content: [], error: true } : { content: [] };
}

export function toolProjection(event: TraceEvent, hidden: (id: string, name: string, original?: JsonValue) => boolean): TraceEvent {
  switch (event.kind) {
    case "call_ended":
      return { ...event, toolCalls: event.toolCalls.map((call) => hidden(call.id, call.name, call.args) ?
        { id: call.id, name: call.name, args: {}, ...(call.began !== undefined ? { began: call.began } : {}) } : call) };
    case "tool_started":
      return hidden(event.callId, event.tool) ? { ...event, args: {} } : event;
    case "tool_update":
      return hidden(event.callId, event.tool) ? { ...event, partial: status(event.partial) } : event;
    case "tool_ended":
      if (event.refused?.by !== "switch" && !hidden(event.callId, event.tool)) return event;
      return { kind: event.kind, callId: event.callId, tool: event.tool, clean: event.clean, endedRun: event.endedRun, ms: event.ms,
        result: status(event.result), ...(event.permission ? { permission: permission(event.permission) } : {}),
        ...(event.permissions ? { permissions: event.permissions.map(permission) } : {}),
        ...(event.refused ? { refused: reason(event.refused) } : {}) };
    case "rule_fired": {
      const { callId, tool, matched: _match, fact: _fact, dropped: _dropped, ...rest } = event.firing;
      return callId && tool && hidden(callId, tool) ? { kind: event.kind, firing: { ...rest, callId, tool } } : event;
    }
    default: return event;
  }
}

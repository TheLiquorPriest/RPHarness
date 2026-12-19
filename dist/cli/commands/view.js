export function liveState(snapshot) {
    return (snapshot.view.docs["pi.live"] ?? {});
}
export function usageState(snapshot) {
    return snapshot.view.docs["pi.usage"];
}
export function liveText(live) {
    return live.generation?.message?.content.map(block => block.type === "text" ? block.text : "").join("") ?? "";
}
export function liveThinking(live) {
    return live.generation?.message?.content
        .map(block => block.type === "thinking" && typeof block.thinking === "string" ? block.thinking : "")
        .filter(Boolean)
        .join(" ")
        .trim();
}
export function entryText(entry) {
    return entry.model?.map(message => typeof message.content === "string" ? message.content :
        message.content.map(block => block.type === "text" ? block.text : "").join("")).join("\n") ?? "";
}
export function entryThinking(entry) {
    return entry.model?.map(message => typeof message.content === "string" ? "" :
        message.content
            .map(block => block.type === "thinking" && typeof block.thinking === "string" ? block.thinking : "")
            .filter(Boolean)
            .join(" "))
        .filter(Boolean)
        .join(" ")
        .trim() ?? "";
}
//# sourceMappingURL=view.js.map
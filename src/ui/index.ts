// PLAN §4. Public Preact kit and universal DOM mounts over the headless client.
export { RphChat, mountRphChat, RphStandaloneApp, mountStandaloneApp } from "./standalone/app.tsx";
export { renderStandaloneHtml } from "./standalone/html.ts";
export { RPH_UI_CSS, applyThemeVars } from "./styles/theme.ts";
export {
  useCatalogSnapshot,
  useChildSession,
  useConversationRead,
  useMediaQuery,
  useSessionSnapshot,
  useTranscript,
} from "./hooks/useClient.ts";
export { VirtualTranscript, TaskGraph, TaskGraphCard } from "./components/VirtualTranscript.tsx";
export { EntryRow } from "./components/EntryRow.tsx";
export { Composer, GateCards } from "./components/Composer.tsx";
export { DocumentSliceViewer, type DocumentSliceViewerProps } from "./components/DocumentSliceViewer.tsx";
export { ContextDrawer, ContextMeter } from "./mobile/MobileDrawerLayout.tsx";
export type { EntryProvenance, RphChatMode, RphChatMountOptions, RphUiSlots } from "rp-harness/client";

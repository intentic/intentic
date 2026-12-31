import type { InjectionKey, Ref } from "vue";

/** The dock's own box (ChatDock), which a line's list opens over (ChatDockSheet); none where a line is drawn outside one. */
export const DOCK_BOX: InjectionKey<Readonly<Ref<HTMLElement | undefined>>> = Symbol(`chat-dock-box`);

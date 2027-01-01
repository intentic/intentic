import type { InjectionKey } from "vue";

/** The way from a panel behind the system's first one back to it: SystemPanel.vue gives it, PanelHead.vue draws it. */
export const GO_BACK: InjectionKey<() => void> = Symbol(`system-panel-back`);

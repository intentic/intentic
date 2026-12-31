import type { InjectionKey, Ref } from "vue";

/** Whether the cover stands over the board (boardOpening.ts). A light under it is drawn at once, and shown as the cover lifts. */
export const BOARD_COVER: InjectionKey<Ref<boolean>> = Symbol(`board cover`);

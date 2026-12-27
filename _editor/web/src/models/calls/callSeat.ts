import { shallowRef } from "vue";

/** Where a phone's shell keeps the line of a call put away: above its page, which moves down for it (ShellMobile.vue). */
// this window's shell, one at a time
export const callSeat = shallowRef<HTMLElement | null>(null);

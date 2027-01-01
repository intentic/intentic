import { sandboxShallowRef } from "@intentic/extension-api";
import { computed } from "vue";
import type { Conversation } from "../session/conversation";
import { conversations } from "./useChat-tabs";

// EVERY CHAT A READER HAS IN FRONT OF THEM IN THIS SANDBOX: the panel's tabs, and Home's own, which is kept out of the tabs
// on purpose (models/home/homeChat.ts). What an account or a model catalog changes about a chat reaches all of them. It
// used to walk the tabs alone, so Home's chat stayed on the provider it was born on: in every recording of somebody
// connecting a model from Home, "Claude isn't connected in this sandbox" stood beside "Google connected" (2026-12-28).

/** Home's chat while Home is on screen, in the sandbox it belongs to. */
export const homeBesideTabs = sandboxShallowRef<Conversation | undefined>(() => undefined);

export const openChats = computed((): readonly Conversation[] => {
    const home = homeBesideTabs.value;
    return home === undefined || conversations.value.includes(home) ? conversations.value : [...conversations.value, home];
});

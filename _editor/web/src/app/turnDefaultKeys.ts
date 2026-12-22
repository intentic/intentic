import { settingKey } from "@intentic/ui/storage";

// The storage keys of what a new conversation starts on (models/conversations/run/turnDefaults.ts). A leaf importing only
// the storage kit, in the bottom layer, because self-heal (app/selfHeal.ts) reads it at the first line of boot, before any
// module that would pull in the catalogs.
//
// The account's settings, each in its drawer (@intentic/ui/storage): the models a person picks name what their account
// runs, and a second account on this browser opened every new chat on the first one's pick. Declared here, at boot, so
// the drawer holds them before the composer's module loads.
//
// Self-heal keeps exactly these across its wipe. Each is a short string that its own `read` validates, so none of them
// can be the poisoned blob a wipe is for, and losing them costs more than a theme: an emptied model map reads as the
// seed catalog's head before the live catalog answers, and every new chat then quietly opened on an older model.

export const TURN_DEFAULT_KEYS = {
    provider: settingKey(`ui-chat-provider`),
    harnesses: settingKey(`ui-chat-harness`),
    models: settingKey(`ui-chat-models`),
    effort: settingKey(`ui-chat-effort`),
    thinking: settingKey(`ui-chat-thinking`),
    auto: settingKey(`ui-chat-auto`),
    computerMode: settingKey(`ui-chat-computer-mode`),
} as const;

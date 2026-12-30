import { namedRoles } from "@intentic/sandbox-contract/schemas/roles";
import type { GettingStarted } from "@intentic/sandbox-contract/schemas/settings";
import { freshEdition } from "../../mode";
import {
    adoptRepoChecks,
    adoptTimezone,
    aiLiteracy,
    aiLiteracyConfirmations,
    answerAudience,
    answerCommitIdentity,
    builtinPrompt,
    confirmAiLiteracy,
    currentSettings,
    readAudience,
    readCommitIdentity,
    readRepoChecks,
    writeSettings,
} from "./preferences";
import { DEMO_SAVINGS } from "./settings";
import { type Doors, okAfter } from "../doors";
import { pushDomains } from "../machine/machineKit";
import { demoModelRoles, demoOutwardActions, demoWornRoles } from "../extensions/declared";
import { demoRoles } from "../extensions/roles";

// What the visitor said about the getting-started checklist, for this page load: put away, steps passed over. Every
// recording but the fresh one is an established sandbox whose owner put the list away long ago, so screenshots of it
// carry no beginner's ring; `?mode=fresh` is where the list is seen.
let gettingStarted: GettingStarted = freshEdition ? {} : { hidden: true };

const write = (settings: ReturnType<typeof currentSettings>): void => {
    const copied = currentSettings().stateCopy;
    writeSettings(settings);
    // The computers hear of the copy on the change signal they hold open, and report back at once.
    if (settings.stateCopy !== copied) {
        pushDomains(`sync`);
    }
};

// With the first name a role answers to, which the daemon serves beside the voice settings (settings.routes.ts).
const served = (): ReturnType<typeof currentSettings> => {
    const settings = currentSettings();
    const called = namedRoles(demoRoles)[0]?.wakeWord;
    return { ...settings, voice: { ...settings.voice, wake: called === undefined ? undefined : { word: called } } };
};

export const settingsDoors = {
    // The sandbox's settings as this page load has written them (preferences.ts): a press sticks until a reload.
    get: served,
    set: (settings) => okAfter(() => write(settings)),
    patch: (fields) => okAfter(() => write({ ...currentSettings(), ...fields })),
    adoptTimezone,
    audience: readAudience,
    setAudience: answerAudience,
    commitIdentity: readCommitIdentity,
    setCommitIdentity: answerCommitIdentity,
    aiLiteracy,
    confirmAiLiteracy,
    aiLiteracyConfirmations,
    builtinPrompt,
    gettingStarted: () => gettingStarted,
    setGettingStarted: (choices) => {
        gettingStarted = choices;
        return gettingStarted;
    },
    savings: () => DEMO_SAVINGS,
    // No rule has ever fired in a recorded demo; an empty table is the honest answer.
    firings: () => ({}),
    // What the installed extensions declare, read off the demo's inventory (extensions/declared.ts).
    outwardActions: () => ({ actions: demoOutwardActions() }),
    modelRoles: () => ({ roles: demoModelRoles(), worn: demoWornRoles() }),
    // What the two repositories in this workspace declare for themselves, in the three states the group has to be
    // able to show: running, waiting on the owner, and held because the file changed under an adoption.
    repoChecks: readRepoChecks,
    adoptRepoChecks: (input) => okAfter(() => adoptRepoChecks(input)),
} satisfies Doors<`settings`>;

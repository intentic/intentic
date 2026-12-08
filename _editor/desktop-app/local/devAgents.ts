import { deviceKey, removeStoredValue, storedValue, storeValue } from "@intentic/ui/storage";

/* AGENTS ON THIS COMPUTER, as the dev stand-in answers for the app (src-tauri/src/host_agents.rs, read by
   src/agents/hostAgents.ts): a first message the app would hold for this window's folder, kept for the tab's reloads.
   `?agentDraft=1` on the dev address writes one; it is read as this module loads, while the address still carries it
   (the page rewrites it before anything asks). */

const DRAFT_KEY = deviceKey(`intentic.local.devAgentDraft`);
const SAMPLE_DRAFT = `The sandbox "shop" on this computer stopped answering. Find out why, and tell me what you would change before you change anything.`;

if (new URL(window.location.href).searchParams.get(`agentDraft`) === `1`) {
    storeValue(DRAFT_KEY, SAMPLE_DRAFT, `session`);
}

/** The app's answer to one of the agents' commands; undefined for any other command. */
export const agentsVerb = (command: string): string | null | undefined => {
    if (command === `host_agents_take_draft`) {
        const held = storedValue(DRAFT_KEY, `session`) ?? null;
        removeStoredValue(DRAFT_KEY, `session`);
        return held;
    }
    return undefined;
};

import { sandboxRef } from "@intentic/extension-api";
import { audienceOfMode, DEFAULT_SANDBOX_MODE, type SandboxMode } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { computed, type ComputedRef, type Ref } from "vue";
import { definePreference } from "@intentic/ui/preference";

// Who the screen is written for. A developer reads git's own words (branch, land, commit, diff) and every panel; a
// maker reads plain ones (draft, accept, version, what changed) over the same mechanisms, with the presses a hands-off
// sandbox makes by itself out of the way. Nothing an agent does depends on it.
//
// WORDS AND PRESSES, NEVER A SESSION'S FACTS (2026-12-24). Which model, login, machine and branch a session ran on, its
// diff, cost, context and cache are drawn alike in both: a sandbox that lands work by itself still has a reader who asks
// who did it. They were hidden from a maker until then, so switching to hands-off emptied the board's cards. The review
// and its diff are one of those facts too: a maker had a page of the documents a conversation made in their place, which
// on a conversation that wrote code said only that it had made none. So is the Changes panel: the same one in both, offered
// to a maker only while it needs a look (models/changes/needsLook.ts).
//
// THE SANDBOX'S MODE DECIDES IT, for everyone on it (2026-12-20): a hands-off sandbox speaks plain words, a hands-on one
// git's. Nobody picks their own any more; a choice kept from before (the daemon's member-audience.json) is not read.
//
// This browser's copy (`ui-audience`) is only what paints before the sandbox answers: the words it was last told.

export type Audience = "developer" | "maker";

const STORAGE_KEY = `ui-audience`;

const isAudience = (value: unknown): value is Audience => value === `developer` || value === `maker`;

// The words on screen. Unset reads as developer, the words of a hands-on sandbox, which every sandbox is until told.
const audience: Ref<Audience> = definePreference<Audience>({
    key: STORAGE_KEY,
    read: (raw) => (isAudience(raw) ? raw : `developer`),
    write: (value) => value,
});

// How the current sandbox runs, as it last said; cleared on a switch, until the next sandbox answers.
const mode = sandboxRef<SandboxMode | undefined>(() => undefined);

// What every screen reads: the words, never written but by the sandbox's answer.
const spoken: ComputedRef<Audience> = computed(() => audience.value);
const maker: ComputedRef<boolean> = computed(() => audience.value === `maker`);

/**
 * How the sandbox said it runs, taken as the words on screen. A daemon from before the mode says nothing of it, and
 * reads as the hands-on sandbox it is.
 */
export const adoptSandboxMode = (next: SandboxMode | undefined): void => {
    mode.value = next;
    audience.value = audienceOfMode(next ?? DEFAULT_SANDBOX_MODE);
};

export function useAudience() {
    return { audience: spoken, maker, mode };
}

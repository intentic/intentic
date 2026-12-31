import type { SandboxSummary } from "@intentic/api-contract";
import { t } from "@intentic/ui/i18n";
import { definePreference } from "@intentic/ui/preference";
import { computed } from "vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { switchableSandboxes } from "../sandbox/live/roster";

// WHERE THIS PERSON'S ASSISTANT LIVES (2026-12-31). Every sandbox has a home conversation; a person with several asks for
// everything in one of them, which hands the work to the rest (models/contacts/reach.ts). This is only which one that is:
// the sandbox itself is like any other. It follows the account (app/accountPreferenceKeys.ts), so Home opens on it wherever
// they sign in. Asked once they have a second sandbox (features/home/room/offer/AssistantOffer.vue), and until then unsaid.

const NOT_NOW = `none`;

const chosen = definePreference<string | undefined>({
    key: `ui-assistant-sandbox`,
    read: (raw) => (raw === null || raw === `` ? undefined : raw),
    write: (id) => id ?? null,
});

const { sandboxes } = useSandbox();

/** A sandbox of the person's own, which has an address to reach it at. */
export type OwnSandbox = SandboxSummary & { readonly daemonUrl: string };

/**
 * The sandboxes that are this person's own, which one yes covers. Not one shared with them, whose owner did not say it, and
 * not an organisation's, which its admins run.
 */
export const ownSandboxes = (rows: readonly SandboxSummary[]): readonly OwnSandbox[] =>
    switchableSandboxes(rows).filter(
        (row): row is OwnSandbox => row.tier === `owner` && row.org === undefined && (row.removedAt ?? null) === null && (row.daemonUrl ?? ``) !== ``,
    );

/** The sandbox their assistant lives in, once it has come up; none while it is not said, or is no longer theirs. */
export const assistantSandbox = computed(() => ownSandboxes(sandboxes.value).find((row) => row.id === chosen.value));

/**
 * Whether where it lives is still to be asked: never said, or the sandbox it was in is gone. One being made for it is on the
 * list from its first press, so nothing asks again meanwhile.
 */
export const assistantUnsaid = computed(
    () => chosen.value === undefined || (chosen.value !== NOT_NOW && !sandboxes.value.some((row) => row.id === chosen.value)),
);

/** It lives in this sandbox from now on. */
export const assistantLivesIn = (sandboxId: string): void => {
    chosen.value = sandboxId;
};

/** "Not now": not asked again, until the person asks for it themselves. */
export const leaveAssistantUnsaid = (): void => {
    chosen.value = NOT_NOW;
};

/** The person asks for it themselves: the question is up again. */
export const askWhereAssistantLives = (): void => {
    if (assistantSandbox.value === undefined) {
        chosen.value = undefined;
    }
};

/** A sandbox's home conversation by name: the one a person has for everything is theirs, any other is its sandbox's. */
export const assistantWord = (sandboxId: string | undefined): string => {
    const home = assistantSandbox.value;
    const name = home === undefined || home.id === sandboxId ? undefined : sandboxes.value.find((row) => row.id === sandboxId)?.name;
    return name === undefined ? t(`home.section.homeConversation`) : t(`home.room.whose`, { name });
};

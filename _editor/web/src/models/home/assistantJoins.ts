import type { SandboxSummary } from "@intentic/api-contract";
import { definePreference } from "@intentic/ui/preference";
import { assistantLivesIn, assistantSandbox, ownSandboxes } from "./assistantSandbox";

// WHAT IS STILL TO BE CONNECTED TO THE ASSISTANT (assistantJoining.ts does it). A person says yes once, for sandboxes that may be
// asleep, or not made yet, and connecting two takes both of them awake and an editor signed in to both. So each waits here by
// its id, with the account, for whichever of their editors finds it awake first. Only what somebody said yes to is ever in
// here: a sandbox taken away from the assistant again is never put back by itself.
// The sandbox an assistant moved out of waits here too, marked, until it directs none of the others any more.

const LEFT = `-`;
// What an account preference holds of ids this long (accountPreferenceKeys.test.ts): the newest asked for.
const KEPT = 18;

const waiting = definePreference<readonly string[]>({
    key: `ui-assistant-joins`,
    read: (raw) => (raw ?? ``).split(`.`).filter((entry) => entry !== ``),
    write: (entries) => (entries.length === 0 ? null : entries.join(`.`)),
});

const keep = (entries: readonly string[]): void => {
    waiting.value = [...new Set(entries)].slice(-KEPT);
};

/** The sandboxes to connect, by id. */
export const joinsWaiting = (): readonly string[] => waiting.value.filter((entry) => !entry.startsWith(LEFT));

export const joinWaits = (sandboxId: string): boolean => waiting.value.includes(sandboxId);

export const joinLater = (sandboxIds: readonly string[]): void => keep([...waiting.value, ...sandboxIds]);

export const joinNoMore = (sandboxId: string): void => keep(waiting.value.filter((entry) => entry !== sandboxId));

/** The sandboxes an assistant moved out of, which are to direct the others no more. */
export const homesLeft = (): readonly string[] => waiting.value.filter((entry) => entry.startsWith(LEFT)).map((entry) => entry.slice(LEFT.length));

export const homeIsLeft = (sandboxId: string): void => keep(waiting.value.filter((entry) => entry !== `${LEFT}${sandboxId}`));

/** The person's yes: it lives in `sandboxId`, and works in every other sandbox of theirs. The one it was in lets go of them. */
export const moveAssistantTo = (sandboxId: string, rows: readonly SandboxSummary[]): void => {
    const before = assistantSandbox.value?.id;
    assistantLivesIn(sandboxId);
    const others = ownSandboxes(rows).flatMap(({ id }) => (id === sandboxId ? [] : [id]));
    const kept = waiting.value.filter((entry) => entry !== sandboxId && entry !== `${LEFT}${sandboxId}`);
    keep([...kept, ...others, ...(before === undefined || before === sandboxId ? [] : [`${LEFT}${before}`])]);
};

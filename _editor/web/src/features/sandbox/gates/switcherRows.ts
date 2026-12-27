import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { SandboxSummary } from "@intentic/api-contract";
import { type SandboxAnswer, sleepingOn } from "../../../client/sandbox/wake/sandboxAnswer";
import { type PresenceReading, presenceOf, type SandboxPresence } from "../../../client/sandbox/wake/sandboxPresence";

// What a removal takes with it is about words rather than wiring. Pure, so it is pinned by a test instead of by
// reading a template.

// WHAT LEAVES WITH A REMOVED SANDBOX. Everything the reader set up lives inside the sandbox, not on the account, so a
// removal takes it along; the dialog used to say only that the box keeps running. A member leaving takes nothing. Each is
// a mark, a name and a few words of example, drawn as a tile: three short tiles are read where three sentences were not.
export interface RemovalTake {
    readonly icon: IconName;
    readonly label: string;
    readonly note: string;
}

export const removalTakes = (tier: string): readonly RemovalTake[] =>
    tier === `owner`
        ? [
              { icon: `key`, label: t(`sandbox.removeAsk.accounts`), note: t(`sandbox.removeAsk.accountsNote`) },
              { icon: `cog`, label: t(`sandbox.removeAsk.settings`), note: t(`sandbox.removeAsk.settingsNote`) },
              { icon: `comments`, label: t(`sandbox.removeAsk.chats`), note: t(`sandbox.removeAsk.chatsNote`) },
          ]
        : [];

// WHETHER A ROW'S MACHINE ANSWERS, in words and ink (client/sandbox/wake/sandboxAnswer.ts). A sandbox asleep wakes when it is
// picked and one booting is on its way, so neither earns the warning a silent box does; one asleep on a computer that is
// off says which computer, since that is what the reader has to go and wake; a box that answers says nothing. Asleep
// was read off a hosted machine only until 2026-10-29, so a sandbox its own computer had put to sleep was "not answering"
// in warning ink.
const answerNote = (answer: SandboxAnswer, machine?: string): { readonly text: string; readonly ink?: string } | undefined => {
    switch (answer) {
        case `asleep`:
            return { text: t(`sandbox.sandboxSwitcher.asleep`) };
        case `unwakeable`:
            return { text: machine === undefined ? t(`sandbox.sandboxSwitcher.asleepComputerOff`) : t(`sandbox.sandboxSwitcher.asleepMachineOff`, { machine }) };
        case `starting`:
            return { text: t(`sandbox.sandboxSwitcher.starting`) };
        case `not-answering`:
            return { text: t(`sandbox.sandboxSwitcher.notAnswering`).toLocaleLowerCase(), ink: `text-warning` };
        case `answering`:
        case `unknown`:
            return undefined;
    }
};

// WHAT A SANDBOX'S PRESENCE DOT SAYS (client/sandbox/wake/sandboxPresence.ts), in the words its tile's hover and accessible
// name carry, since the dot is not read out. A hover's note is a few words, so asleep is the short word here. `working` is
// how many of its agents work, and `machine` the computer it sleeps on, where known.
export const presenceWords = (presence: SandboxPresence | undefined, { working = 0, machine }: { working?: number | undefined; machine?: string | undefined } = {}): string | undefined => {
    switch (presence) {
        case `working`:
            return t(`sandbox.sandboxSwitcher.agentsWorking`, { count: working }, working);
        case `awake`:
            return t(`sandbox.sandboxSwitcher.awake`);
        case `starting`:
            return answerNote(`starting`)?.text;
        case `asleep`:
            return t(`sandbox.sandboxSwitcher.asleepShort`);
        case `away`:
            return answerNote(`unwakeable`, machine)?.text;
        case `fault`:
            return answerNote(`not-answering`)?.text;
        case `unknown`:
        case undefined:
            return undefined;
    }
};

// WHAT A SANDBOX'S PLATE SAYS UNDER ITS NAME (components/rail/SandboxPlate.vue): the most pressing thing first, what waits
// for the reader, then its agents at work, then whether it is awake.
export const plateStanding = ({
    needsYou = 0,
    working = 0,
    presence,
    machine,
}: {
    needsYou?: number | undefined;
    working?: number | undefined;
    presence?: SandboxPresence | undefined;
    machine?: string | undefined;
}): string | undefined => {
    if (needsYou > 0) {
        return t(`home.otherSandboxes.needing`, { count: needsYou }, needsYou);
    }
    return presence === `working` && working > 0 ? t(`shell.os.inbox.working`, { count: working }, working) : presenceWords(presence, { machine });
};

/** What its dot says, for a sandbox this window reads itself. */
export const presenceNote = (sandbox: SandboxSummary, reading: PresenceReading | undefined): string | undefined =>
    presenceWords(presenceOf(sandbox, reading), { working: reading?.working, machine: sleepingOn(sandbox) });

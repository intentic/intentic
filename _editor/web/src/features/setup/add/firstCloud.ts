import type { SandboxSummary } from "@intentic/api-contract";
import type { HostedTierId } from "@intentic/constants";
import { type AddOption, COMMAND, HOSTED } from "./useAddSandbox";

/* THE FIRST CLOUD SANDBOX IS MADE WITHOUT A FORM (2026-12-21). "Start in your browser" on intentic.dev is the whole ask, and
   its visitor was then asked five more things after signing in (a name, who handles the code, how careful agents are,
   where it runs, on which plan), each already answered by a default nobody new has a reason to change. So an account with
   no sandbox at all, sent by the cloud entry (router/hostedEntry.ts) with no plan named, goes straight to its sandbox
   being made; every one of those answers stays changeable in its settings. Anyone else gets the form: a plan is a
   purchase, a second sandbox is a choice, and a free machine this account cannot have right now is said there with the
   ways on. Decided off the account's own list, so a reload finds the sandbox it made instead of making another. */

/** What the address asked for: a machine of ours, and on which plan when it named one. */
export interface CloudAsk {
    readonly machine: `hosted` | undefined;
    readonly tier: HostedTierId | undefined;
}

/** Whether the ask alone could start one: ours, no plan named, and an account whose list was read and is empty. */
export const firstCloudAsked = (ask: CloudAsk, rows: readonly SandboxSummary[] | undefined): boolean =>
    ask.machine === `hosted` && ask.tier === undefined && rows !== undefined && rows.length === 0;

/** Whether a machine of ours can start in one press right now, once the platform's offers were read. */
export const cloudOffered = (options: readonly AddOption[]): boolean => options.some((option) => option.value === HOSTED);

/**
 * The pick an address asks for by name (`machine=`): a machine of ours, or the command for one of the reader's own, which is
 * what the site's "Get the command" buttons ask for. The app installs on its own computer itself, so there `mine` is
 * left to the first pick on offer.
 */
export const pickAsked = (machine: unknown, inApp: boolean): string | undefined => {
    if (machine === `hosted`) {
        return HOSTED;
    }
    return machine === `mine` && !inApp ? COMMAND : undefined;
};

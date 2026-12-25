import type { StatusVariant } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { nameScore } from "@intentic/ui/name-search";
import type { BrowserAccount } from "../../../extensions/useBrowserAccounts";

// The accounts a role speaks through and the ones it could, as lines a reader takes in at a glance: the account's own
// name, what that name leaves out, and its state only where it cannot act.

/** Why an account cannot act now, and the press that ends it, where the reader has one. */
export interface AccountTrouble {
    readonly label: string;
    readonly tone: StatusVariant;
    readonly fix?: `sign-in` | `rebuild` | `pair`;
}

export interface AccountLine {
    readonly id: string;
    readonly name: string;
    readonly detail?: string | undefined;
    /** Absent for an id the role names that this sandbox has no account for. */
    readonly account?: BrowserAccount | undefined;
    readonly trouble?: AccountTrouble | undefined;
}

// An account that never got a name of its own took its site's slug, so the site is its name.
const nameOf = (account: BrowserAccount): string => (account.id === account.platform ? account.site : account.id);

const troubleOf = (account: BrowserAccount): AccountTrouble => {
    switch (account.step) {
        case `rebuild`:
            return { label: t(`capabilities.capabilityFieldRow.needsRebuild`), tone: `warning`, fix: `rebuild` };
        case `pair`:
            return { label: t(`capabilities.connections.needsPairing`), tone: `warning`, fix: `pair` };
        // The owner's own browser, closed or asleep: it is back when they open it.
        case `away`:
            return { label: t(`capabilities.connections.offline`), tone: `neutral` };
        default:
            return { label: t(`sandbox.roleForm.accountNotSignedIn`), tone: `warning`, fix: `sign-in` };
    }
};

const lineOf = (account: BrowserAccount, connected: ReadonlySet<string>): AccountLine => ({
    id: account.id,
    name: nameOf(account),
    detail: account.detail,
    account,
    trouble: connected.has(account.id) ? undefined : troubleOf(account),
});

/**
 * The accounts a role names, in the order it names them. An id no account answers to keeps its line, so what the role
 * reaches is never quietly shorter than the card says; `known` false (the accounts not read yet, or unreadable) says
 * nothing about it, since nobody knows.
 */
export const spokenLines = (
    ids: readonly string[],
    accounts: readonly BrowserAccount[],
    connected: readonly string[],
    known: boolean,
): readonly AccountLine[] => {
    const live = new Set(connected);
    const byId = new Map(accounts.map((account) => [account.id, account]));
    return ids.map((id) => {
        const account = byId.get(id);
        if (account !== undefined) {
            return lineOf(account, live);
        }
        return { id, name: id, trouble: known && !live.has(id) ? { label: t(`sandbox.roleIdentity.notHere`), tone: `warning` } : undefined };
    });
};

// Numbered names in the order a person counts them: `reddit-2` before `reddit-10`.
const counted = new Intl.Collator(undefined, { numeric: true, sensitivity: `base` });

/** Every account of the sandbox, by the name each is read by, which keeps `reddit-work` beside `reddit-studio`. */
export const choiceLines = (accounts: readonly BrowserAccount[], connected: readonly string[]): readonly AccountLine[] => {
    const live = new Set(connected);
    return accounts.map((account) => lineOf(account, live)).toSorted((left, right) => counted.compare(left.name, right.name));
};

/** What a typed word leaves, by the account's name first, else by its site and whose it is; best first. */
export const findLines = (lines: readonly AccountLine[], query: string): readonly AccountLine[] => {
    if (query.trim() === ``) {
        return lines;
    }
    return lines
        .flatMap((line) => {
            const score = nameScore(line.name, `${line.id} ${line.account?.site ?? ``} ${line.detail ?? ``}`, query);
            return score === undefined ? [] : [{ line, score }];
        })
        .toSorted((left, right) => right.score - left.score)
        .map(({ line }) => line);
};

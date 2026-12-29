import type { LocalBrowserOtherAccount, LocalBrowserState } from "@intentic/web/local-host";

/* THE PERSON'S OTHER ACCOUNTS STOOD IN FOR (src-tauri/src/browser/accounts.rs). `?accounts` has two of them from the start, and
   `?accounts=Work,Shop,Club` those; `?accounts=0` is an engine that keeps none apart. */

const COLOURS = 6;
const asked = new URLSearchParams(window.location.search).get(`accounts`);
let next = 1;
let accounts: LocalBrowserOtherAccount[] = [];
const add = (name: string): number => {
    const id = next++;
    accounts = [...accounts, { id, name: name.trim(), colour: (id - 1) % COLOURS }];
    return id;
};
if (asked !== `0`) {
    (asked === `` ? [`Work`, `Shop`] : (asked?.split(`,`) ?? [])).forEach(add);
}

/** What the page is told of them. */
export const accountsSaid = (isPrivate: boolean): Pick<LocalBrowserState, `accounts` | `takesAccounts`> =>
    isPrivate || asked === `0` ? {} : { accounts, takesAccounts: true };

/** A tab's, asked for by its number: none for the usual one. */
export const accountOf = (id: number | undefined): number | undefined => accounts.find((held) => held.id === id)?.id;

interface Asked {
    readonly id?: unknown;
    readonly name?: unknown;
}

/** `gone` closes the tabs of one, and `tell` says how things stand. */
export const accountVerbs = (given: Asked, gone: (id: number) => void, tell: () => void): Readonly<Record<string, () => unknown>> => ({
    browser_account_add: () => {
        const id = add(String(given.name));
        tell();
        return id;
    },
    browser_account_rename: () => {
        accounts = accounts.map((held) => (held.id === given.id ? { ...held, name: String(given.name) } : held));
        tell();
    },
    browser_account_remove: () => {
        accounts = accounts.filter((held) => held.id !== given.id);
        gone(Number(given.id));
        tell();
    },
});

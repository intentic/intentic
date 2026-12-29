import type { LocalBrowserOtherAccount } from "../../../app/environments/localHost";
import { initialOf, type StripAccount, type StripTab } from "../../../features/browsers/stripTab";

// The person's other accounts as the browser draws them (the app's src-tauri/src/browser/accounts.rs keeps them): a colour the
// app gives out, and a letter, since a colour alone says nothing to somebody who does not tell it from the next.

// As many as the app counts to, each as far from the ones before it as the wheel has room.
const HUES = [255, 60, 150, 310, 205, 5];

/** The letter an account goes by: its name's first, with the first one after it that no other account of that letter has there. */
const markOf = (name: string, others: readonly string[]): string => {
    const first = initialOf(name) ?? `?`;
    const rivals = others.filter((other) => initialOf(other) === first).map((other) => [...other.toLocaleLowerCase()]);
    if (rivals.length === 0) {
        return first;
    }
    const letters = [...name.toLocaleLowerCase()];
    const own = letters.find((char, at) => at > 0 && char.trim() !== `` && rivals.every((rival) => rival[at] !== char));
    return `${first}${own ?? ``}`;
};

/** Each account by its number. */
export const accountFaces = (accounts: readonly LocalBrowserOtherAccount[] = []): ReadonlyMap<number, StripAccount> =>
    new Map(
        accounts.map(({ id, name, colour }) => {
            const others = accounts.filter((other) => other.id !== id).map((other) => other.name);
            return [id, { name, mark: markOf(name, others), hue: HUES[colour % HUES.length] ?? 255 }];
        }),
    );

/** A tab of the strip as one signed in with `account`; as it is for the usual one. */
export const withAccount = (tab: StripTab, account: StripAccount | undefined): StripTab =>
    account === undefined ? tab : { ...tab, account, note: tab.note === undefined ? account.name : `${tab.note} · ${account.name}` };

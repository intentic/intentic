import type { TranslatorVerification } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { TranslatorAccount } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { demoState } from "../../states";

/* GOOGLE ACCOUNTS WAITING ON THEIR OWNER, `?verify=`. There is no Google here for a visitor to verify an account with, so
   an account counts as verified the second time it is asked about: the first return to the page still finds it waiting, as
   one does when its reader came back halfway. */

const asked = demoState(`verify`);

const ASK_MS = asked === `slow` ? 6_000 : 900;
// Of the thirty, how many wait: more than the list shows while folded.
const WAITING = 9;
const HELD = 30;

export const wantsOwner = (): TranslatorAccount[`cooling`] => ({
    reason: `Verify your account to continue.`,
    verify: `https://accounts.google.com/signin/continue`,
});

/** The provider's rows as `?verify=` has them: a long list with many waiting, else the ones the page has anyway. */
export const withManyWaiting = (rows: TranslatorAccount[]): TranslatorAccount[] => {
    const [serving] = rows;
    if (asked === undefined || serving === undefined) {
        return rows;
    }
    return Array.from({ length: HELD }, (_, index) => {
        const label = `seat-${String(index + 1).padStart(2, `0`)}@acme.dev`;
        const row: TranslatorAccount = { ...serving, name: `antigravity-seat-${index + 1}.json`, label };
        // Every third, so the order the list puts them in is seen to be the list's own.
        return index % 3 === 1 && index < WAITING * 3 ? { ...row, cooling: wantsOwner() } : row;
    });
};

const asks = new Map<string, number>();

/** Google's word on one account, a moment after it is asked; a cleared one takes turns again. */
export const askVerification = async (row: TranslatorAccount): Promise<TranslatorVerification> => {
    await new Promise((resolve) => setTimeout(resolve, ASK_MS));
    const nth = (asks.get(row.name) ?? 0) + 1;
    asks.set(row.name, nth);
    if (asked === `never` || nth < 2) {
        return { verification: `wanted` };
    }
    delete row.cooling;
    return { verification: `clear` };
};

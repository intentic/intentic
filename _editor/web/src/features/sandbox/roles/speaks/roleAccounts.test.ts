import type { BrowserAccount } from "../../../extensions/useBrowserAccounts";
import { choiceLines, findLines, spokenLines } from "./roleAccounts";

// The lines of the Speaks as tab: what each account is called, and its state only where it cannot act.

const account = (id: string, platform: string, more: Partial<BrowserAccount> = {}): BrowserAccount => ({
    id,
    platform,
    site: platform,
    logo: undefined,
    icon: `globe`,
    step: `sign-in`,
    ...more,
});

it(`says nothing of an account that can act, and why of one that cannot`, () => {
    const accounts = [
        account(`reddit-work`, `reddit`),
        account(`x-company`, `x`),
        account(`shop`, `website`, { step: `rebuild` }),
        account(`laptop`, `chrome`, { step: `pair` }),
        account(`desk`, `chrome`, { step: `away` }),
    ];
    const lines = spokenLines([`reddit-work`, `x-company`, `shop`, `laptop`, `desk`], accounts, [`reddit-work`], true);
    expect(lines.map((line) => line.trouble?.label)).toEqual([undefined, `not signed in`, `needs rebuild`, `needs pairing`, `offline`]);
    // The owner's own closed browser has no press that opens it; every other trouble has one.
    expect(lines.map((line) => line.trouble?.fix)).toEqual([undefined, `sign-in`, `rebuild`, `pair`, undefined]);
});

it(`keeps an id no account answers to, and calls it missing only once the accounts are known`, () => {
    const missing = (known: boolean, connected: string[] = []) => spokenLines([`old-inbox`], [], connected, known)[0]!;
    expect(missing(true)).toMatchObject({ id: `old-inbox`, name: `old-inbox`, trouble: { label: `Not in this sandbox` } });
    expect(missing(false).trouble).toBeUndefined();
    // The daemon still acts through it, so the card is only one this reader is not shown.
    expect(missing(true, [`old-inbox`]).trouble).toBeUndefined();
});

it(`calls an account that never got a name of its own by its site`, () => {
    const [line] = spokenLines([`reddit`], [account(`reddit`, `reddit`, { site: `Reddit` })], [`reddit`], true);
    expect(line!.name).toBe(`Reddit`);
});

it(`lists every account by the name it is read by, counting numbers as a person does`, () => {
    const accounts = [account(`reddit-10`, `reddit`), account(`x`, `x`, { site: `Another` }), account(`reddit-2`, `reddit`)];
    expect(choiceLines(accounts, []).map((line) => line.name)).toEqual([`Another`, `reddit-2`, `reddit-10`]);
});

it(`finds an account by its name first, then by its site and whose it is`, () => {
    const lines = choiceLines(
        [
            account(`main`, `reddit`, { site: `Reddit`, detail: `Reddit · acme` }),
            account(`reddit-work`, `reddit`, { site: `Reddit` }),
            account(`x-company`, `x`, { detail: `acmeshop` }),
        ],
        [],
    );
    expect(findLines(lines, `reddit`).map((line) => line.id)).toEqual([`reddit-work`, `main`]);
    expect(findLines(lines, `acmeshop`).map((line) => line.id)).toEqual([`x-company`]);
    expect(findLines(lines, `  `)).toBe(lines);
    expect(findLines(lines, `nowhere`)).toEqual([]);
});

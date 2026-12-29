// An account is made where a page is to open with one, and taken away with a yes to what goes along.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import type { LocalBrowserHost, LocalBrowserOtherAccount, LocalBrowserUnnamed } from "../../../app/environments/localHost";
import { mounting } from "../../../testing/mounting";
import BrowserAccounts from "./BrowserAccounts.vue";

const mountAccounts = mounting();
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => jest.restoreAllMocks());

const WORK: LocalBrowserOtherAccount = { id: 1, name: `Work`, colour: 0 };
const setUp = (accounts: readonly LocalBrowserOtherAccount[] = [WORK]) => {
    const asked: unknown[] = [];
    let wanted: ((unnamed: LocalBrowserUnnamed) => void) | undefined;
    const host = unstubbed<LocalBrowserHost>(`host`, {
        act: async (act) => void asked.push(act),
        addAccount: async (name) => {
            asked.push([`add`, name]);
            return 7;
        },
        removeAccount: async (id) => {
            asked.push([`remove`, id]);
            if (asked.length === 1) {
                throw new Error(`The disk is full.`);
            }
        },
        onNameAccount: (heard) => {
            wanted = heard;
            return () => undefined;
        },
    });
    const menu = document.createElement(`button`);
    document.body.append(menu);
    let opened: { open: () => void } | undefined;
    mountAccounts(
        {
            components: { BrowserAccounts },
            setup: () => ({ host, accounts, menu, hold: (made: unknown) => (opened = made as { open: () => void }) }),
            template: `<BrowserAccounts :ref="hold" :host="host" :accounts="accounts" :menu="menu" />`,
        },
        {},
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] },
    );
    return { asked, want: (unnamed: LocalBrowserUnnamed) => wanted?.(unnamed), open: () => opened?.open() };
};
const button = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll<HTMLButtonElement>(`button`)].find((one) => [one.textContent?.trim(), one.getAttribute(`aria-label`)].includes(label));
const type = (text: string): void => {
    const field = document.querySelector<HTMLInputElement>(`form input`);
    if (field !== null) {
        field.value = text;
        field.dispatchEvent(new Event(`input`, { bubbles: true }));
    }
};

it(`opens the link it was asked about once the account has a name nobody else's is`, async () => {
    const { asked, want } = setUp();
    want({ tab: 4, url: `https://mail.test/` });
    await waitFor(() => expect(button(`Open`)?.disabled).toBe(true));
    type(` work`);
    await waitFor(() => expect(button(`Open`)?.disabled).toBe(false));
    button(`Open`)?.click();
    await waitFor(() => expect(document.body.textContent).toContain(`You have an account with that name.`));
    expect(asked).toEqual([]);
    type(`Shop`);
    button(`Open`)?.click();
    await waitFor(() =>
        expect(asked).toEqual([
            [`add`, `Shop`],
            { do: `as`, id: 4, account: 7, url: `https://mail.test/` },
        ]),
    );
    await waitFor(() => expect(document.querySelector(`form`)).toBeNull());
});

it(`takes one away only on a yes, and says why where it could not`, async () => {
    const { asked, open } = setUp();
    open();
    await waitFor(() => expect(button(`Delete Work`)).toBeInstanceOf(HTMLButtonElement));
    button(`Delete Work`)?.click();
    await waitFor(() => expect(document.body.textContent).toContain(`Delete Work?`));
    expect(document.body.textContent).toContain(`deletes its sign-ins, cookies and site data`);
    expect(asked).toEqual([]);
    button(`Delete`)?.click();
    await waitFor(() => expect(document.body.textContent).toContain(`The disk is full.`));
    button(`Delete`)?.click();
    await waitFor(() => expect(document.body.textContent).not.toContain(`Delete Work?`));
    expect(asked).toEqual([
        [`remove`, 1],
        [`remove`, 1],
    ]);
});

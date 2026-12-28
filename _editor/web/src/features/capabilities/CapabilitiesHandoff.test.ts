// An add that ends pending has not finished; the remaining step (a one-liner, a login, a rebuild) is named on the
// entry just filled in. These pin what stays on screen for each of the three.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { insidePath, page as pageOf } from "@intentic/sandbox-contract/app-routes";
import type { CapabilityStatus, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type PropType, defineComponent, h, nextTick } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import type { GrantChip } from "../../models/capabilities/grants";
import { BOX, capabilitiesPage, contributing, submit } from "../../testing/capabilitiesPage";

const page = await capabilitiesPage({
    enabled: [
        contributing({ id: `linux`, kind: `device`, name: `Linux PC`, category: `devices` }),
        contributing({ id: `reddit`, kind: `browser`, name: `Reddit`, category: `social` }),
    ],
    // The two dialogs mint real credentials against a daemon; the stubs render only what's open and on what.
    hostDialog: defineComponent({
        props: { visible: Boolean, id: String, platform: String, grants: Array as PropType<readonly GrantChip[]> },
        render() {
            const grants = this.grants?.map(({ word }: GrantChip) => word).join(`, `);
            return this.visible ? h(`div`, { "data-connect": this.id, "data-platform": this.platform }, grants) : null;
        },
    }),
    browserDialog: defineComponent({
        props: { visible: Boolean, capability: String, label: String, mode: String },
        render() {
            // Records both the mode and the connection: a hand-off must land on the right step and the right account.
            return this.visible ? h(`div`, { "data-browser": this.capability, "data-mode": this.mode }, this.label) : null;
        },
    }),
});

const submitForm = async (el: HTMLElement): Promise<void> => {
    submit(el);
    await waitFor(() => expect(page.add).toHaveBeenCalledTimes(1));
    // The write runs in the operations ledger, which answers the page a few turns after the daemon does.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

// `add` writes what the daemon would write, with the status its handler would report.
const start = (entry: `linux` | `reddit`, status: CapabilityStatus, held: CapabilitySummary[] = []): HTMLElement => {
    activeSandboxId.value = BOX;
    page.capabilities.value = held;
    page.push.mockClear();
    page.add.mockReset();
    page.add.mockImplementation(async ({ id, config }) => {
        page.capabilities.value = [...page.capabilities.value, { id, kind: entry === `linux` ? `device` : `browser`, status, config, secrets: [] }];
    });
    return page.open(entry, held.length === 0 ? {} : { new: `1` });
};

it(`hands over the machine's command when a device is added, instead of returning to the catalog`, async () => {
    const el = start(`linux`, { state: `pending`, detail: `click Connect and run the one-liner on that device` });

    await submitForm(el);

    // Opened on the just-created machine: the suggested name and the entry's platform.
    const dialog = el.querySelector(`[data-connect]`);
    expect(dialog?.getAttribute(`data-connect`)).toBe(`linux`);
    expect(dialog?.getAttribute(`data-platform`)).toBe(`linux`);
    // Grant stated is whatever the switches were left on, not a fixed sentence.
    expect(dialog?.textContent).toContain(`Run commands`);
    expect(page.push).not.toHaveBeenCalled();
});

it(`opens the sign-in window when a browser account is added and the login is what is missing`, async () => {
    const el = start(`reddit`, { state: `pending`, detail: `log in to connect your account` });

    await submitForm(el);

    const window = el.querySelector(`[data-browser]`);
    expect(window?.getAttribute(`data-browser`)).toBe(`reddit`);
    expect(window?.getAttribute(`data-mode`)).toBe(`login`);
    expect(page.push).not.toHaveBeenCalled();
});

// Same entry, pending on the other thing: no browser is installed yet, so the remedy is a rebuild elsewhere.
it(`does not open the sign-in window when the browser is still waiting on a rebuild`, async () => {
    const el = start(`reddit`, { state: `pending`, detail: `rebuild the sandbox to install the browser (Environment entry)` });

    await submitForm(el);

    expect(el.querySelector(`[data-browser]`)).toBeNull();
    // Still no navigation: the row naming the rebuild lives on the entry.
    expect(page.push).not.toHaveBeenCalled();
    // Names it and leads to it in two halves: the status badge is the daemon's words, the link beside it goes to the
    // remedy.
    const environment = insidePath(BOX, pageOf.sandboxSettings(`environment`));
    const link = [...el.querySelectorAll(`a`)].find((anchor) => anchor.getAttribute(`href`) === environment);
    expect(link).toEqual(expect.any(Object));
    expect(el.textContent).toContain(`rebuild the sandbox to install the browser`);
});

// One site, two accounts: every row's button must act on that row's own signed-in browser, not whichever account
// is first.
it(`opens the account a row belongs to when one site is connected twice`, async () => {
    // Add pressed: the tile already lists an account, so the form is the new row's.
    const el = start(`reddit`, { state: `active` }, [
        { id: `reddit`, kind: `browser`, status: { state: `active` }, config: { platform: `reddit` }, secrets: [] },
    ]);

    // Form pre-fills a free name over the taken one, so submit adds a second account instead of overwriting the first.
    await submitForm(el);
    expect(page.add).toHaveBeenCalledWith(expect.objectContaining({ id: `reddit-2` }));

    // Two rows in list order; the second row's button opens the second account.
    const opens = [...el.querySelectorAll(`button`)].filter((button) => button.textContent?.includes(`Open browser`));
    expect(opens).toHaveLength(2);
    opens[1]!.click();
    await nextTick();

    const window = el.querySelector(`[data-browser]`);
    expect(window?.getAttribute(`data-browser`)).toBe(`reddit-2`);
    // Names the account, not the entry: two windows on one site must be tellable apart.
    expect(window?.textContent).toBe(`reddit-2`);
});

it(`leaves the form on screen with the failure when the apply fails, offering no command`, async () => {
    const el = start(`linux`, { state: `pending` });
    page.add.mockRejectedValueOnce(new Error(`no host platform "linux"`));

    await submitForm(el);

    expect(el.textContent).toContain(`no host platform "linux"`);
    expect(el.querySelector(`[data-connect]`)).toBeNull();
    expect(page.push).not.toHaveBeenCalled();
});

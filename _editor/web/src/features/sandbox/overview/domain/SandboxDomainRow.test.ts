// The own-domain row and its dialog: whom it is drawn for, a name on its way to the platform, the records with what was
// found of each, the sandbox asked to check in once the certificate is there, and removing it.
import "@intentic/testing/dom";
import type { SandboxDomain, SandboxDomainAnswer } from "@intentic/api-contract";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import { queryClient } from "../../../../lib/queryPersistence";
import { forgetOperations } from "../../../../workbench/operations/operations";
import SandboxDomainRow from "./SandboxDomainRow.vue";
import { DOMAIN_DOORS } from "./useOwnDomain";

const DOMAIN: SandboxDomain = {
    domain: `dev.acme.test`,
    state: `records`,
    records: [
        { kind: `sandbox`, type: `CNAME`, name: `dev.acme.test`, value: `edge.example.test`, state: `ok` },
        { kind: `apps`, type: `CNAME`, name: `*.dev.acme.test`, value: `edge.example.test`, state: `elsewhere`, found: `old.example.test` },
        {
            kind: `proof`,
            type: `CNAME`,
            name: `_acme-challenge.dev.acme.test`,
            value: `_acme-challenge.abcdef012345.sbx.example.test`,
            state: `missing`,
        },
    ],
    checkedAt: null,
};
const answer = (domain: SandboxDomain | null, over: Partial<SandboxDomainAnswer> = {}): SandboxDomainAnswer => ({
    offered: true,
    supported: true,
    domain,
    ...over,
});

let held = answer(null);
const sandboxDomain = {
    get: jest.fn(async () => held),
    set: jest.fn(async (_input: { sandboxId: string; domain: string }) => (held = answer(DOMAIN))),
    check: jest.fn(async () => held),
    remove: jest.fn(async () => (held = answer(null))),
};
const active = ref<{ id: string; tier: MemberTier }>({ id: `s1`, tier: `owner` });
const refresh = jest.fn(async () => undefined);
const relink = jest.fn(async () => {
    held = held.domain === null ? held : answer({ ...held.domain, state: `live` });
});

let app: App | undefined;
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};
const mount = async (): Promise<void> => {
    const el = document.createElement(`dl`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxDomainRow) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.provide(DOMAIN_DOORS, { platform: sandboxDomain, active, refresh, relink });
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await settle();
};
const shown = (): string => document.body.textContent ?? ``;
const row = (): HTMLButtonElement | null => document.body.querySelector(`[data-setting="overview-domain"] button`);
const button = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>(`[role="dialog"] button`)].findLast((each) => each.textContent?.trim() === label);
const press = async (label: string): Promise<void> => {
    await waitFor(() => expect(button(label)).not.toBeUndefined());
    button(label)?.click();
    await settle();
};
const openDialog = async (): Promise<void> => {
    await waitFor(() => expect(row()).not.toBeNull());
    row()?.click();
    await waitFor(() => expect(document.body.querySelector(`[role="dialog"]`)).not.toBeNull());
};
const type = async (text: string): Promise<void> => {
    const field = document.body.querySelector<HTMLInputElement>(`[role="dialog"] input`)!;
    field.value = text;
    field.dispatchEvent(new Event(`input`));
    await settle();
    field.form?.dispatchEvent(new Event(`submit`, { cancelable: true }));
    await settle();
};

afterEach(() => {
    held = answer(null);
    active.value = { id: `s1`, tier: `owner` };
    for (const each of [...Object.values(sandboxDomain), refresh, relink]) {
        each.mockClear();
    }
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
    forgetOperations();
});

it(`is the owner's, where the platform offers one`, async () => {
    active.value = { id: `s1`, tier: `maintainer` };
    await mount();
    expect(row()).toBeNull();
    expect(sandboxDomain.get).not.toHaveBeenCalled();
    app?.unmount();
    active.value = { id: `s1`, tier: `owner` };
    held = answer(null, { offered: false });
    await mount();
    await waitFor(() => expect(sandboxDomain.get).toHaveBeenCalledTimes(1));
    expect(row()).toBeNull();
});

it(`sends a domain to the platform and shows its records with what was found of each`, async () => {
    await mount();
    await openDialog();
    await type(`acme`);
    expect(shown()).toContain(`Enter a domain such as dev.example.com.`);
    expect(sandboxDomain.set).not.toHaveBeenCalled();

    await type(`https://dev.acme.test/`);
    expect(sandboxDomain.set).toHaveBeenCalledWith({ sandboxId: `s1`, domain: `https://dev.acme.test/` });
    await waitFor(() => expect(document.body.querySelectorAll(`[data-record]`)).toHaveLength(3));
    const record = (kind: string): string => document.body.querySelector(`[data-record="${kind}"]`)?.textContent ?? ``;
    expect(record(`sandbox`)).toContain(`Found`);
    expect(record(`apps`)).toContain(`Points to old.example.test`);
    expect(record(`proof`)).toContain(`_acme-challenge.abcdef012345.sbx.example.test`);
    expect(shown()).toContain(`Waiting for DNS`);
    expect(relink).not.toHaveBeenCalled();
});

// It hears of its domain when it checks in, which is hourly otherwise.
it(`has the sandbox check in once its certificate is there, and reads its row again`, async () => {
    held = answer({ ...DOMAIN, state: `sandbox` });
    await mount();
    await waitFor(() => expect(relink).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await openDialog();
    await waitFor(() => expect(shown()).toContain(`Live`));
    expect(relink).toHaveBeenCalledTimes(1);
});

it(`asks a sandbox too old for one to be updated instead`, async () => {
    held = answer({ ...DOMAIN, state: `sandbox` }, { supported: false });
    await mount();
    await openDialog();
    await waitFor(() => expect(shown()).toContain(`Update this sandbox to use the domain.`));
    expect(relink).not.toHaveBeenCalled();
});

it(`says why the certificate was refused, in the CA's words`, async () => {
    held = answer({ ...DOMAIN, state: `certificate`, orderError: `CAA record forbids issuance` });
    await mount();
    await openDialog();
    await waitFor(() => expect(shown()).toContain(`CAA record forbids issuance`));
});

it(`removes it after asking, and has the sandbox check in to hear so`, async () => {
    held = answer({ ...DOMAIN, state: `live` });
    await mount();
    await openDialog();
    await press(`Remove domain`);
    await waitFor(() => expect(shown()).toContain(`Remove dev.acme.test?`));
    expect(sandboxDomain.remove).not.toHaveBeenCalled();
    await press(`Remove`);
    await waitFor(() => expect(sandboxDomain.remove).toHaveBeenCalledWith({ sandboxId: `s1` }));
    await waitFor(() => expect(relink).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(row()?.textContent).toContain(`Add a domain`));
});

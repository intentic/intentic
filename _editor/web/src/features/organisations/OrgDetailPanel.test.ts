// An organisation's install sticks, on its console: the key an admin saves is written into a file with what only the installer
// is told, and never sent back; the PCs it brought up are counted beside it, and it can be stopped.
import "@intentic/testing/dom";
import type { OrgDetail } from "@intentic/api-contract";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { queryClient } from "../../lib/queryPersistence";
import { mounting } from "../../testing/mounting";
import { forgetOperations } from "../../workbench/operations/operations";

const FILE = { platform: `https://api.example`, key: `iok_made` };
const org = (over: Partial<OrgDetail> = {}): OrgDetail => ({
    id: `a`,
    name: `Office A`,
    role: `admin`,
    policy: { sections: {} },
    policyVersion: 1,
    members: [],
    sandboxes: [],
    installKeys: [{ id: `k1`, madeBy: `ana@office.example`, createdAt: `2026-12-01T09:00:00Z`, computers: 3, lastUsedAt: `2026-12-20T09:00:00Z` }],
    ...over,
});
const BOX = { id: `s1`, name: `ana-pc`, ownerEmail: `ana@office.example`, joined: false };
const ASK = { id: `a1`, section: `models`, title: `Change models`, by: `piotr@office.example`, at: `2026-12-26T09:00:00Z`, sandboxId: `s2`, sandboxName: `piotr-pc` } as const;
const makeInstallKey = jest.fn(async (_input: unknown) => ({ file: FILE, org: org() }));
const revokeInstallKey = jest.fn(async (_input: unknown) => org({ installKeys: [] }));
const answerAsk = jest.fn(async (_input: unknown) => org({ asks: [] }));
const endAsk = jest.fn(async (_input: unknown) => org());
const bindSandbox = jest.fn(async (_input: unknown) => org({ sandboxes: [BOX] }));
const get = jest.fn(async (_input: unknown) => org({ sandboxes: [{ ...BOX, joined: true }] }));
const api = { makeInstallKey, revokeInstallKey, answerAsk, endAsk, bindSandbox, get };
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { org: api } }));
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes: computed(() => [{ id: `s1`, name: `ana-pc`, tier: `owner` }]) }) }));
jest.doMock(`../../client/auth/useAccount`, () => ({ useAccount: () => ({ user: ref({ email: `ana@office.example` }) }) }));
const join = jest.fn(async (_input: unknown, _options: unknown): Promise<unknown> => ({ bound: true }));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: { org: { join } } }));
const saved: { blob: Blob; name: string }[] = [];
jest.doMock(`../../lib/files/saveBlob`, () => ({ saveBlob: (blob: Blob, name: string) => void saved.push({ blob, name }) }));

const { default: OrgDetailPanel } = await import("./OrgDetailPanel.vue");

const mountHere = mounting();
const show = (detail: OrgDetail): HTMLElement => mountHere(OrgDetailPanel, { org: detail }, { plugins: [installI18n] });
const button = (label: string): HTMLButtonElement | undefined => [...document.querySelectorAll(`button`)].find((candidate) => candidate.textContent.trim() === label);

afterEach(() => {
    saved.length = 0;
    jest.clearAllMocks();
    queryClient.clear();
    forgetOperations();
});

it(`saves a key file with what the installer alone is told, and says where it goes`, async () => {
    show(org());
    expect(document.body.textContent).toContain(`ana@office.example · 3 PCs · last used`);
    [...document.querySelectorAll(`label`)].find((label) => label.textContent.includes(`Install without asking`))!.querySelector(`input`)!.click();
    button(`Save key file`)!.click();
    await waitFor(() => expect(document.body.textContent).toContain(`Copy it onto the stick`));
    expect(makeInstallKey.mock.calls).toEqual([[{ orgId: `a` }]]);
    expect(saved.map(({ name }) => name)).toEqual([`intentic-organisation.json`]);
    expect(JSON.parse(await saved[0]!.blob.text())).toEqual({ ...FILE, unattended: true });
});

it(`revokes a key, and offers nobody but an admin any of it`, async () => {
    show(org());
    button(`Revoke`)!.click();
    await waitFor(() => expect(revokeInstallKey.mock.calls).toEqual([[{ orgId: `a`, keyId: `k1` }]]));
    expect(saved).toEqual([]);
    mountHere.unmount();
    show(org({ role: `member`, installKeys: undefined }));
    expect(document.body.textContent).not.toContain(`install sticks`);
});

it(`answers a person's request with one press, and only an admin is shown any`, async () => {
    show(org({ asks: [{ ...ASK, why: `translations` }] }));
    expect(document.body.textContent).toContain(`piotr@office.example · piotr-pc`);
    expect(document.body.textContent).toContain(`“translations”`);
    button(`Allow for an hour`)!.click();
    await waitFor(() => expect(answerAsk.mock.calls).toEqual([[{ orgId: `a`, askId: `a1`, answer: `hour` }]]));
    mountHere.unmount();
    show(org({ role: `member`, asks: undefined }));
    expect(document.body.textContent).not.toContain(`Waiting for your answer`);
});

it(`allows an agent's request once, and sends a no with the word it was given`, async () => {
    show(org({ asks: [{ ...ASK, need: `need-1`, section: `environment`, title: `Install ffmpeg` }] }));
    expect(document.body.textContent).toContain(`Install ffmpeg`);
    expect(document.body.textContent).toContain(`Agent of piotr@office.example`);
    expect(button(`Allow`)?.disabled).toBe(false);
    button(`Decline`)!.click();
    await waitFor(() => expect(document.querySelector(`input[maxlength="280"]`)).not.toBeNull());
    const note = document.querySelector<HTMLInputElement>(`input[maxlength="280"]`)!;
    note.value = `Use the shared one`;
    note.dispatchEvent(new Event(`input`));
    note.form!.requestSubmit();
    await waitFor(() => expect(answerAsk.mock.calls).toEqual([[{ orgId: `a`, askId: `a1`, answer: `declined`, note: `Use the shared one` }]]));
});

it(`adds a sandbox and lets the admins in from that sandbox itself, and says what is left where it did not answer`, async () => {
    show(org());
    const pick = [...document.querySelectorAll(`select`)].find((select) => select.textContent.includes(`ana-pc`))!;
    pick.value = `s1`;
    pick.dispatchEvent(new Event(`change`));
    await waitFor(() => expect(button(`Add to organisation`)!.disabled).toBe(false));
    button(`Add to organisation`)!.click();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(join.mock.calls).toEqual([[{ orgId: `a` }, { context: { at: `s1` } }]]);
    mountHere.unmount();
    show(org({ sandboxes: [BOX, { ...BOX, id: `s2`, name: `piotr-pc`, ownerEmail: `piotr@office.example` }] }));
    expect(document.body.textContent).toContain(`Only you can open it`);
    expect(document.body.textContent).toContain(`Only piotr@office.example can open it until they let the admins in`);
    // Only its owner is offered it: nobody lets anyone into somebody else's computer.
    expect([...document.querySelectorAll(`button`)].filter((candidate) => candidate.textContent.trim() === `Let the admins in`)).toHaveLength(1);
});

it(`shows what an answer opened in one sandbox, and closes it again`, async () => {
    show(org({ sandboxes: [{ ...BOX, joined: true, cloud: true, opened: [{ askId: `a9`, section: `models` }] }] }));
    expect(document.body.textContent).toContain(`Cloud, paid by ana@office.example`);
    expect(document.body.textContent).toContain(`Models is open here`);
    button(`Close`)!.click();
    await waitFor(() => expect(endAsk.mock.calls).toEqual([[{ orgId: `a`, askId: `a9` }]]));
});

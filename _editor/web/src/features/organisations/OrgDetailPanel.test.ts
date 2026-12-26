// An organisation's install sticks, on its console: the key an admin saves is written into a file with what only the installer
// is told, and never sent back; the PCs it brought up are counted beside it, and it can be stopped.
import "@intentic/testing/dom";
import type { OrgDetail } from "@intentic/api-contract";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { computed } from "vue";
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
const makeInstallKey = jest.fn(async (_input: unknown) => ({ file: FILE, org: org() }));
const revokeInstallKey = jest.fn(async (_input: unknown) => org({ installKeys: [] }));
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { org: { makeInstallKey, revokeInstallKey } } }));
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes: computed(() => []) }) }));
const saved: { blob: Blob; name: string }[] = [];
jest.doMock(`../../lib/files/saveBlob`, () => ({ saveBlob: (blob: Blob, name: string) => void saved.push({ blob, name }) }));

const { default: OrgDetailPanel } = await import("./OrgDetailPanel.vue");

const mountHere = mounting();
const show = (detail: OrgDetail): HTMLElement => mountHere(OrgDetailPanel, { org: detail }, { plugins: [installI18n] });
const button = (label: string): HTMLButtonElement | undefined => [...document.querySelectorAll(`button`)].find((candidate) => candidate.textContent.trim() === label);

afterEach(() => {
    saved.length = 0;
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
    document.body.replaceChildren();
    show(org({ role: `member`, installKeys: undefined }));
    expect(document.body.textContent).not.toContain(`install sticks`);
});

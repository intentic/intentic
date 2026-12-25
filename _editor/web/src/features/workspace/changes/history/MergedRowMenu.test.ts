// UNDOING A ROW, FROM ITS MENU TO GIT. The press rewrites everybody's files, so what is pinned is that nothing is sent
// before the question is answered, that the question names all that goes, and that a refusal is said rather than lost.
import "@intentic/testing/dom";
import type { GitActionResult } from "@intentic/sandbox-contract/schemas/git/git-history";
import type { MergedCommit } from "@intentic/sandbox-contract/schemas/git/merged-work";
import PrimeVue from "primevue/config";
import { h, nextTick, ref } from "vue";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import type { ProcedureInput } from "../../../../client/sandbox/sandboxRpc";
import { mergedTimeline, type MergedRow } from "../../../../models/changes/merged/mergedTimeline";
import { mounting } from "../../../../testing/mounting";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import { forgetOperations } from "../../../../workbench/operations/operations";

const revert = jest.fn<(input: ProcedureInput<`git.revert`>) => Promise<GitActionResult>>();
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ git: { revert } }) }));

const { default: MergedRowMenu } = await import("./MergedRowMenu.vue");
const mount = mounting();

const NOON = new Date(2026, 11, 24, 12).getTime();
const HOUR = 3_600_000;
const commit = (sha: string, at: number, subject: string): MergedCommit => ({
    repo: `shop`,
    sha,
    at,
    subject,
    sessions: [{ id: `a`, title: `Exports` }],
    files: 1,
    additions: 1,
    deletions: 0,
});
const rowOf = (commits: readonly MergedCommit[]): MergedRow => {
    const row = mergedTimeline(commits)[0]?.entries[0];
    if (row?.type !== `row`) {
        throw new Error(`expected a row, got ${String(row?.type)}`);
    }
    return row;
};
const TWICE = rowOf([commit(`bbb`, NOON + HOUR, `feat: stream exports`), commit(`aaa`, NOON, `feat: add exports`)]);

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) {
        await Promise.resolve();
        await nextTick();
    }
};
// By its last match: the menu's row and the question's confirm say the same word, and the question is drawn after it.
const press = async (words: string, selector: string): Promise<void> => {
    const found = [...document.querySelectorAll<HTMLElement>(selector)].findLast((element) => element.textContent?.includes(words));
    if (found === undefined) {
        throw new Error(`nothing says ${words}: ${document.body.textContent}`);
    }
    found.click();
    await settle();
};
const question = (): string => document.querySelector(`[role="dialog"]`)?.textContent ?? ``;

const openOn = async (row: MergedRow): Promise<void> => {
    const menu = ref<InstanceType<typeof MergedRowMenu>>();
    mount({ render: () => h(MergedRowMenu, { ref: menu }) }, {}, { plugins: [(app) => app.use(PrimeVue)] });
    menu.value?.open(new MouseEvent(`contextmenu`, { cancelable: true }), row);
    await settle();
};

beforeEach(() => {
    forgetOperations();
    revert.mockReset();
    revert.mockResolvedValue({ ok: true });
});

test(`asks first, naming every update that goes, then takes them back newest first`, async () => {
    await openOn(TWICE);
    expect(document.body.textContent).toContain(`All 2 updates`);

    await press(`Revert`, `[role="menu"] a, [role="menubar"] a`);
    expect(question()).toContain(`Stream exports`);
    expect(question()).toContain(`Add exports`);
    expect(revert).not.toHaveBeenCalled();

    await press(`Revert`, `[role="dialog"] button`);
    expect(revert.mock.calls.map(([{ sha }]) => sha)).toEqual([`bbb`, `aaa`]);
});

test(`keeps the question open on what git would not take back`, async () => {
    revert.mockResolvedValueOnce({ ok: false, reason: `export.ts conflicts` });
    await openOn(TWICE);
    await press(`Revert`, `[role="menu"] a, [role="menubar"] a`);
    await press(`Revert`, `[role="dialog"] button`);

    expect(question()).toContain(`Couldn't revert it in shop: export.ts conflicts`);
});

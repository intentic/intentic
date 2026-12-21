// A home's landed row and the commit its card files for it, read one against the other: the land the row names, the
// commit's line, and its revert, which takes each repository's commit back newest first and says what refused.
// Second (2026-12-15): the revert lived in the row's own refs and "already reverted" in one window's memory. Switching
// chat mid-revert drew the row again idle beside the loop still running, so a second revert could start, and after a
// reload or in another window a land already reverted offered Revert again. The revert is a ledger run now, and the
// repository's history says whether it is taken back.
import type { GitActionResult, GitCommit } from "@intentic/sandbox-contract/schemas/git/git-history";
import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { HomeCommit } from "@intentic/sandbox-contract/schemas/agents";
import * as actualSandboxRpc from "../../client/sandbox/sandboxRpc";
import type { ProcedureInput, SandboxRpc } from "../../client/sandbox/sandboxRpc";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { effectScope } from "vue";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

const revert = jest.fn<(input: ProcedureInput<`git.revert`>) => Promise<GitActionResult>>();
const log = jest.fn<SandboxRpc["git"]["log"]>();
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ git: { revert, log } }) }));

const {
    commitShas,
    historyRead,
    homeCommitOf,
    homeRevertKey,
    homeRevertRun,
    landOfRow,
    revertedIn,
    revertHomeCommit,
    reverted,
    useRevertedInHistory,
} = await import("./homeCommits");
const { forgetOperations, operationAt, operationRunning, startOperation } = await import("../../workbench/operations/operations");
const { queryClient } = await import("../../lib/queryPersistence");

const ROOT = `abc1234def5678abc1234def5678abc1234def56`;
const WEB = `fed9876cba5432fed9876cba5432fed9876cba54`;
const commit = (commits: HomeCommit[`commits`], land = `land-1`): HomeCommit => ({ land, at: 1, subject: `Add a dark mode toggle`, commits });

beforeEach(() => {
    revert.mockReset();
    log.mockReset();
    forgetOperations();
    queryClient.clear();
});

// A commit as the daemon's log reads it, with only what a revert is told by.
const entry = (sha: string, body = ``): GitCommit => ({
    sha,
    short: sha.slice(0, 7),
    parents: [],
    subject: ``,
    body,
    author: ``,
    email: ``,
    at: 0,
    refs: [],
    head: false,
});
// The commit `git revert --no-edit` makes, as its body says.
const revertOfSha = (sha: string, of: string): GitCommit => entry(sha, `This reverts commit ${of}.`);
const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
};

it(`reads the land a landed row names, and nothing off any other row`, () => {
    const landed = { role: `notice` as const, noticeCode: noticeCode({ code: `landed`, params: { land: `land-1` } }) };
    expect(landOfRow(landed)).toBe(`land-1`);
    expect(landOfRow({ role: `notice`, noticeCode: noticeCode({ code: `landed` }) })).toBeUndefined();
    expect(landOfRow({ role: `notice`, noticeCode: noticeCode({ code: `landHeld` }) })).toBeUndefined();
    expect(landOfRow({ role: `assistant`, noticeCode: landed.noticeCode })).toBeUndefined();
});

it(`finds the commit a land became once the card files it, and none before or for another land`, () => {
    const filed = commit([{ repo: `root`, sha: ROOT }]);
    expect(homeCommitOf({ commits: [filed] }, `land-1`)).toBe(filed);
    expect(homeCommitOf({ commits: [filed] }, `land-2`)).toBeUndefined();
    expect(homeCommitOf({}, `land-1`)).toBeUndefined();
    expect(homeCommitOf({ commits: [filed] }, undefined)).toBeUndefined();
});

it(`says one commit by its short sha, and several each by its repository`, () => {
    expect(commitShas(commit([{ repo: `root`, sha: ROOT }]))).toBe(`abc1234`);
    expect(
        commitShas(
            commit([
                { repo: `root`, sha: ROOT },
                { repo: `intentic`, sha: WEB },
            ]),
        ),
    ).toBe(`root abc1234 · intentic fed9876`);
});

it(`reverts each repository's commit newest first, and remembers the land as taken back`, async () => {
    revert.mockResolvedValue({ ok: true });
    const landed = commit(
        [
            { repo: `root`, sha: ROOT },
            { repo: `web`, sha: WEB },
        ],
        `land-3`,
    );
    expect(await revertHomeCommit(landed, undefined)).toEqual([]);
    expect(revert.mock.calls.map(([input]) => input)).toEqual([
        { repo: `web`, sha: WEB },
        { repo: `root`, sha: ROOT },
    ]);
    expect(reverted(landed)).toBe(true);
});

it(`tries every repository, and says in git's words what refused`, async () => {
    revert.mockResolvedValueOnce({ ok: false, reason: `CONFLICT (content): Merge conflict in a.ts` });
    revert.mockRejectedValueOnce(new SandboxHttpError(403, `Maintainers only.`));
    const landed = commit(
        [
            { repo: `root`, sha: ROOT },
            { repo: `web`, sha: WEB },
        ],
        `land-4`,
    );
    expect(await revertHomeCommit(landed, `box-1`)).toEqual([
        { repo: `web`, reason: `CONFLICT (content): Merge conflict in a.ts` },
        { repo: `root`, reason: `Maintainers only.` },
    ]);
    expect(revert).toHaveBeenCalledTimes(2);
    expect(reverted(landed)).toBe(false);
});

it(`reads a land as taken back once every repository's history holds a revert of its commit that nothing put back`, () => {
    const landed = commit([
        { repo: `root`, sha: ROOT },
        { repo: `web`, sha: WEB },
    ]);
    const rootReverted = [revertOfSha(`r1`, ROOT), entry(`x`), entry(ROOT)];
    expect(revertedIn(landed, new Map([[`root`, rootReverted]]))).toBe(false);
    expect(
        revertedIn(
            landed,
            new Map([
                [`root`, rootReverted],
                [`web`, [entry(WEB)]],
            ]),
        ),
    ).toBe(false);
    expect(
        revertedIn(
            landed,
            new Map([
                [`root`, rootReverted],
                [`web`, [revertOfSha(`w1`, WEB), entry(WEB)]],
            ]),
        ),
    ).toBe(true);
    // git's Reapply is a revert of the revert: the work is back, and so is the press.
    const reapplied = [revertOfSha(`r2`, `r1`), ...rootReverted];
    expect(revertedIn(commit([{ repo: `root`, sha: ROOT }]), new Map([[`root`, reapplied]]))).toBe(false);
    // Taken back again after the reapply.
    expect(revertedIn(commit([{ repo: `root`, sha: ROOT }]), new Map([[`root`, [revertOfSha(`r3`, ROOT), ...reapplied]]]))).toBe(true);
    expect(revertedIn(commit([]), new Map())).toBe(false);
});

it(`reads the history on the conversation's own sandbox, so a land reverted before a reload says so after it`, async () => {
    log.mockResolvedValue({ repo: `root`, commits: [revertOfSha(`r1`, ROOT), entry(ROOT)], hasMore: true });
    const landed = commit([{ repo: `root`, sha: ROOT }], `land-5`);
    const scope = effectScope();
    const taken = scope.run(() =>
        useRevertedInHistory(
            () => landed,
            () => `box-1`,
            () => true,
        ),
    );
    await settle();
    expect(taken?.value).toBe(true);
    expect(log).toHaveBeenCalledWith({ repo: `root`, limit: 200 }, { context: { at: `box-1`, background: true } });
    // Nothing in this window pressed it.
    expect(reverted(landed)).toBe(false);
    scope.stop();
});

it(`asks history nothing where the row could not offer the press`, async () => {
    const scope = effectScope();
    const taken = scope.run(() =>
        useRevertedInHistory(
            () => commit([{ repo: `root`, sha: ROOT }]),
            () => `box-1`,
            () => false,
        ),
    );
    await settle();
    expect(taken?.value).toBe(false);
    expect(log).not.toHaveBeenCalled();
    scope.stop();
});

it(`runs a land's revert in the ledger, so a row drawn again mid-revert reads it going and starts no second one`, async () => {
    let answer: (result: GitActionResult) => void = () => undefined;
    revert.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const landed = commit([{ repo: `root`, sha: ROOT }], `land-6`);
    const key = homeRevertKey(landed.land);
    const first = startOperation(key, homeRevertRun(landed, undefined));
    await settle();
    expect(operationRunning(key)).toBe(true);
    // The row the chat switch unmounted is drawn again and pressed: the run already out is left alone.
    expect(await startOperation(key, homeRevertRun(landed, undefined))).toBeUndefined();
    answer({ ok: true });
    expect((await first)?.value).toEqual([]);
    expect(revert).toHaveBeenCalledTimes(1);
    expect(reverted(landed)).toBe(true);
});

it(`keeps what a revert refused on the ledger after the row that pressed it is gone, and reads history again`, async () => {
    revert.mockResolvedValue({ ok: false, reason: `CONFLICT (content): Merge conflict in a.ts` });
    const landed = commit([{ repo: `root`, sha: ROOT }], `land-7`);
    const read = historyRead(`root`, `box-1`).queryKey.value;
    queryClient.setQueryData(read, { repo: `root`, commits: [entry(ROOT)], hasMore: false });
    await startOperation(homeRevertKey(landed.land), homeRevertRun(landed, `box-1`));
    expect(operationAt(homeRevertKey(landed.land))?.value).toEqual([{ repo: `root`, reason: `CONFLICT (content): Merge conflict in a.ts` }]);
    expect(queryClient.getQueryState(read)?.isInvalidated).toBe(true);
    expect(reverted(landed)).toBe(false);
});

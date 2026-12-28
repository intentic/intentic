import type { ApprovalSummary, PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { type IntenticApi, resetSandboxScope } from "@intentic/extension-api";
import { fakeSessionApi } from "@intentic/extension-api/session-testing";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { effectScope } from "vue";
import { BULK, startBulk } from "./bulkRun";
import { bindHost, host } from "../host";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { usePostEdit } from "./usePostEdit";

// Hold back all, pressed with posts counting down, then the reader goes to read the agent's chat. These hold that the
// writes are the window's run, not the page's loop: they go on with no queue open, a refused one is said as a receipt
// rather than into a page nobody draws, and a queue opened meanwhile finds the run going and starts no second one.

await registerExtensionMessages(extensionIdOf(manifest), messages);

const post = (id: string, over: Partial<PostApprovalSummary> = {}): PostApprovalSummary => ({
    id,
    kind: `post`,
    platform: `x`,
    content: `post ${id}`,
    status: `approved`,
    scheduledAt: 1_000,
    ...over,
});

type Approvals = IntenticApi[`sandbox`][`rpc`][`approvals`];
type Upsert = Parameters<Approvals[`upsert`]>[0];

// The daemon's upsert: each write waits for the test to answer it, by item id.
const fakeDaemon = () => {
    const session = fakeSessionApi();
    const answers = new Map<string, PromiseWithResolvers<{ ok: true }>>();
    const written: Upsert[] = [];
    const upsert = jest.fn((approval: Upsert) => {
        written.push(approval);
        const answer = Promise.withResolvers<{ ok: true }>();
        answers.set(approval.id, answer);
        return answer.promise;
    });
    bindHost(
        unstubbed<IntenticApi>(`host`, {
            ...session.api,
            sandbox: unstubbed<IntenticApi[`sandbox`]>(`sandbox`, {
                rpc: unstubbed<IntenticApi[`sandbox`][`rpc`]>(`rpc`, { approvals: unstubbed<Approvals>(`approvals`, { upsert }) }),
            }),
        }),
    );
    const answer = (id: string, refusal?: string): void => {
        const pending = answers.get(id);
        if (refusal === undefined) {
            pending?.resolve({ ok: true });
        } else {
            pending?.reject(new Error(refusal));
        }
    };
    return { session, written, upsert, answer };
};

// One queue page watching the bulk run, as it sets up; `close` is it going.
const openQueue = () => {
    const scope = effectScope();
    const bulk = scope.run(() => host().operations.use(BULK()))!;
    return { bulk, close: (): void => scope.stop() };
};

const reread = jest.fn(() => Promise.resolve());
const holding: readonly ApprovalSummary[] = [post(`a`), post(`b`, { content: `Ship it on Friday` }), post(`c`)];

beforeEach(() => {
    resetSandboxScope();
    reread.mockClear();
});

test(`hold back all goes on after the queue closed, every item held, and a refusal is said as a receipt`, async () => {
    const daemon = fakeDaemon();
    const queue = openQueue();
    const holdingBack = startBulk(`hold`, holding, reread);
    expect(queue.bulk.busy.value).toBe(true);
    queue.close();

    daemon.answer(`a`);
    daemon.answer(`b`, `The sandbox is offline.`);
    daemon.answer(`c`);
    await holdingBack;

    // Every item was written, held with its deadline cleared, the refused one included in the attempt.
    expect(daemon.written.map((item) => [item.id, item.status, item.scheduledAt])).toEqual([
        [`a`, `proposed`, undefined],
        [`b`, `proposed`, undefined],
        [`c`, `proposed`, undefined],
    ]);
    expect(daemon.session.receipts).toEqual([{ tone: `problem`, title: `Could not hold those back.`, detail: `Ship it on Friday: The sandbox is offline.` }]);
    expect(reread).toHaveBeenCalledTimes(1);

    // The queue opened after reads how it ended, once.
    const reopened = openQueue();
    expect(reopened.bulk.failure.value).toEqual({ title: `Could not hold those back.`, detail: `Ship it on Friday: The sandbox is offline.` });
    reopened.close();
    const later = openQueue();
    expect(later.bulk.run.value).toBeUndefined();
    later.close();
});

test(`a queue opened while it runs finds it running, and a second press starts nothing`, async () => {
    const daemon = fakeDaemon();
    const holdingBack = startBulk(`hold`, holding, reread);

    const queue = openQueue();
    expect(queue.bulk.busy.value).toBe(true);
    expect(queue.bulk.progress.value).toEqual({ done: 0, of: 3 });
    await startBulk(`approve`, holding, reread);
    expect(daemon.upsert).toHaveBeenCalledTimes(3);

    daemon.answer(`a`);
    await waitFor(() => expect(queue.bulk.progress.value).toEqual({ done: 1, of: 3 }));
    daemon.answer(`b`);
    daemon.answer(`c`);
    await holdingBack;
    expect(queue.bulk.busy.value).toBe(false);
    // Seen ending where it was watched: no receipt.
    expect(daemon.session.receipts).toEqual([]);
    queue.close();
});

test(`approve all sends the words under the caret first, and stops when they are refused`, async () => {
    const daemon = fakeDaemon();
    const scope = effectScope();
    const edit = scope.run(() => usePostEdit())!;
    await edit.open(post(`a`, { status: `proposed` }));
    edit.content.value = `fixed a word`;
    edit.touch();

    const approving = startBulk(`approve`, [post(`a`, { status: `proposed` })], reread);
    await waitFor(() => expect(daemon.written.map((item) => (item.kind === `post` ? item.content : undefined))).toEqual([`fixed a word`]));
    daemon.answer(`a`, `The sandbox is offline.`);
    await approving;

    // The edit was refused, so nothing was approved: approving would have published the words before the fix.
    expect(daemon.written).toHaveLength(1);
    expect(host().operations.at(BULK())?.failure).toEqual({ title: `Could not approve everything.`, detail: `Could not save your changes.` });
    scope.stop();
});

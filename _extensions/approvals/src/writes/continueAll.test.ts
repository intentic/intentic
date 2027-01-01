import type { PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { type IntenticApi, resetSandboxScope } from "@intentic/extension-api";
import { fakeSessionApi } from "@intentic/extension-api/session-testing";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { effectScope } from "vue";
import { CONTINUE, continueAll } from "./continueAll";
import { bindHost, host } from "../host";
import { messages } from "../i18n";
import { manifest } from "../manifest";

// Continue, pressed on everything one login stopped, then the reader goes to read the agent's chat. These hold that the
// writes are the window's run, not the card's loop: they go on with no card open, a refused one is said as a receipt rather
// than on a card nobody draws, and a card opened meanwhile finds the run going and starts no second one.

await registerExtensionMessages(extensionIdOf(manifest), messages);

const post = (id: string, over: Partial<PostApprovalSummary> = {}): PostApprovalSummary => ({
    id,
    kind: `post`,
    platform: `x`,
    content: `post ${id}`,
    status: `blocked`,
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

// The card of what one wall stopped, by the first of them, watching its run as it sets up; `close` is it going.
const openCard = (first: string) => {
    const scope = effectScope();
    const going = scope.run(() => host().operations.use(CONTINUE(first)))!;
    return { going, close: (): void => scope.stop() };
};

const reread = jest.fn(() => Promise.resolve());
const stopped = [post(`a`), post(`b`, { content: `Ship it on Friday` }), post(`c`)] as const;

beforeEach(() => {
    resetSandboxScope();
    reread.mockClear();
});

test(`goes on after the card closed, a yes to every item, and says a refusal as a receipt`, async () => {
    const daemon = fakeDaemon();
    const card = openCard(`a`);
    const continuing = continueAll(stopped, reread);
    expect(card.going.busy.value).toBe(true);
    card.close();

    daemon.answer(`a`);
    daemon.answer(`b`, `The sandbox is offline.`);
    daemon.answer(`c`);
    await continuing;

    expect(daemon.written.map((item) => [item.id, item.status])).toEqual([
        [`a`, `approved`],
        [`b`, `approved`],
        [`c`, `approved`],
    ]);
    const refused = { title: `Could not approve everything.`, detail: `Ship it on Friday: The sandbox is offline.` };
    expect(daemon.session.receipts).toEqual([{ tone: `problem`, ...refused }]);
    expect(reread).toHaveBeenCalledTimes(1);

    // The card opened after reads how it ended, once; the card of another wall reads nothing of it.
    const other = openCard(`b`);
    expect(other.going.failure.value).toBeUndefined();
    other.close();
    const reopened = openCard(`a`);
    expect(reopened.going.failure.value).toEqual(refused);
    reopened.close();
    const later = openCard(`a`);
    expect(later.going.run.value).toBeUndefined();
    later.close();
});

test(`a card opened while it runs finds it running, and a second press starts nothing`, async () => {
    const daemon = fakeDaemon();
    const continuing = continueAll(stopped, reread);

    const card = openCard(`a`);
    expect(card.going.busy.value).toBe(true);
    expect(card.going.progress.value).toEqual({ done: 0, of: 3 });
    await continueAll(stopped, reread);
    expect(daemon.upsert).toHaveBeenCalledTimes(3);

    daemon.answer(`a`);
    await waitFor(() => expect(card.going.progress.value).toEqual({ done: 1, of: 3 }));
    daemon.answer(`b`);
    daemon.answer(`c`);
    await continuing;
    expect(card.going.busy.value).toBe(false);
    // Seen ending where it was watched: no receipt.
    expect(daemon.session.receipts).toEqual([]);
    card.close();
});

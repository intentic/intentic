import "@intentic/testing/dom";
import type { SendJob } from "@intentic/sandbox-contract/schemas/sends";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import type { ProcedureInput } from "../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { sandboxSummary } from "../../testing/sandboxSummary";
import type { SendPlace } from "./sendPlaces";
import type { SendToItem } from "./sendToAsk";

// A send this window started, from the press to its row or its receipt saying how it ended: the other sandbox hands its own
// pass for each file, this one carries them.

const HERE = `box`;
const LAPTOP: SendPlace = { kind: `sandbox`, id: `laptop`, name: `ada-laptop` };
const DESK: SendPlace = { kind: `contact`, id: `c-desk`, name: `research-desk` };
const SOURCE: SendToItem[`source`] = { kind: `workspace`, paths: [`docs/plan.pdf`] };
const ITEMS: readonly SendToItem[] = [{ source: SOURCE, name: `plan.pdf` }];
const job = (over: Partial<SendJob> = {}): SendJob => ({
    id: `job-1`,
    state: `sent`,
    names: [`plan.pdf`],
    sentBytes: 10,
    totalBytes: 10,
    startedAt: 0,
    ...over,
});

type Context = { readonly context?: { readonly at?: string } };
const start = jest.fn<(input: ProcedureInput<`sends.start`>, options?: Context) => Promise<SendJob>>();
const list = jest.fn<() => Promise<{ sends: SendJob[] }>>();
const passDownload = jest.fn<(input: ProcedureInput<`peers.passDownload`>, options?: Context) => Promise<{ pass: string; expiresAt: number }>>();
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ sends: { start, list }, peers: { passDownload } }) }));
jest.doMock(`../../app/storage/activeSandbox`, () => ({ activeSandboxId: { value: HERE } }));
jest.doMock(`../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ sandboxes: { value: [sandboxSummary({ id: `laptop`, daemonUrl: `https://laptop.example.com` })] } }),
}));
const queue = jest.fn<(receipt: { tone: string; title: string; detail?: string }) => void>();
jest.doMock(`../../workbench/notifications/notifications`, () => ({ useNotifications: () => ({ queue }) }));

const { forgetEnded, sendingTo, startSend } = await import(`./sendFiles`);
const { askSendTo, closeSendTo } = await import(`./sendToAsk`);

const go = jest.fn<() => void>();
const ended = async (place: SendPlace): Promise<void> => {
    for (let turn = 0; turn < 50 && queue.mock.calls.length === 0 && sendingTo(ITEMS, place)?.state === `sending`; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
};

beforeEach(() => {
    for (const each of [start, list, passDownload, queue, go]) {
        each.mockReset();
    }
    start.mockResolvedValue(job({ state: `sending`, sentBytes: 0 }));
    list.mockResolvedValue({ sends: [job({ paths: [`downloads/plan.pdf`] })] });
    passDownload.mockResolvedValue({ pass: `let-it-in`, expiresAt: 1 });
    closeSendTo();
    forgetEnded();
});

it(`sends to another sandbox on that sandbox's own pass, and its row then opens the file there`, async () => {
    askSendTo(ITEMS);
    await startSend(ITEMS, LAPTOP, { go });
    await ended(LAPTOP);
    const [asked, there] = passDownload.mock.calls[0] ?? [];
    expect(there?.context?.at).toBe(`laptop`);
    expect(start.mock.calls[0]?.[0]).toEqual({
        sources: [SOURCE],
        to: { kind: `sandbox`, url: `https://laptop.example.com`, passes: [{ upload: asked?.upload ?? ``, pass: `let-it-in` }] },
    });
    expect(start.mock.calls[0]?.[1]?.context?.at).toBe(HERE);
    expect(sendingTo(ITEMS, LAPTOP)).toMatchObject({
        state: `sent`,
        there: { sandbox: `laptop`, page: { page: `workspace`, params: { path: `downloads/plan.pdf` } } },
    });
    // Its row said it, so no receipt does.
    expect(queue).not.toHaveBeenCalled();
});

it(`says on a receipt how one ended whose panel was put away`, async () => {
    list.mockResolvedValue({ sends: [job({ message: { id: `0190a5b2-0000-7000-8000-000000000001`, thread: `t-1` } })] });
    await startSend(ITEMS, DESK, { text: `Have a look`, go });
    await ended(DESK);
    expect(start.mock.calls[0]?.[0].to).toEqual({ kind: `contact`, contact: `c-desk`, text: `Have a look` });
    expect(queue.mock.calls.map(([receipt]) => [receipt.tone, receipt.title])).toEqual([[`done`, `plan.pdf is on its way to research-desk`]]);
    expect(sendingTo(ITEMS, DESK)).toBeUndefined();
});

it(`says why nothing went: a sandbox not updated yet, one that does not answer, and one that restarted on the way`, async () => {
    const why = async (): Promise<string | undefined> => {
        queue.mockClear();
        await startSend(ITEMS, LAPTOP, { go });
        await ended(LAPTOP);
        return queue.mock.calls[0]?.[0].detail;
    };
    passDownload.mockRejectedValueOnce(new SandboxHttpError(404, `no such route`));
    expect(await why()).toBe(`ada-laptop needs an update before it can take files.`);
    passDownload.mockRejectedValueOnce(new TypeError(`fetch failed`));
    expect(await why()).toBe(`ada-laptop is not answering.`);
    list.mockResolvedValue({ sends: [] });
    expect(await why()).toBe(`The sandbox restarted while sending.`);
});

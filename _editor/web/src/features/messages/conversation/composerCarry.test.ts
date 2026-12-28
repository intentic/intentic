import { S2S_MESSAGE_BYTES_MAX } from "@intentic/sandbox-contract/schemas/s2s";
import type { SendJob } from "@intentic/sandbox-contract/schemas/sends";
import { unstubbed } from "@intentic/testing";
import type { ProcedureInput } from "../../../client/sandbox/sandboxRpc";
import * as uploadsOriginal from "../../../client/sandbox/sandboxRawUpload";
import { MESSAGES_API, type MessagesApi } from "../../../models/messages/messagesApi";
import { inSetup, provided } from "../../../testing/inSetup";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// A message whose files are more than a message holds itself, or are on a connected computer: they are put into the
// sandbox in parts, which then carries all of it. The outbox's own send is never asked.

const start = jest.fn<(input: ProcedureInput<`sends.start`>) => Promise<SendJob>>();
const list = jest.fn<() => Promise<{ sends: SendJob[] }>>();
const upload = jest.fn<(key: string, file: File, options: { query: { upload: string; total: string }; onProgress: (loaded: number) => void }) => Promise<void>>();
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ sends: { start, list } }) }));
jest.doMock(`../../../client/sandbox/sandboxRawUpload`, () => ({ ...uploadsOriginal, sandboxRawUpload: upload }));

const { useComposer } = await import(`./useComposer`);
const { forgetOperations } = await import(`../../../workbench/operations/operations`);

const job = (over: Partial<SendJob>): SendJob => ({ id: `job-1`, state: `sent`, names: [], sentBytes: 0, startedAt: 0, ...over });
const composing = () => inSetup(() => useComposer({ to: `c-desk`, thread: `t-1` }), { provides: [provided(MESSAGES_API, unstubbed<MessagesApi>(`messages`, {}))] }).result;
const film = (): File => {
    const file = new File([`a`], `film.mp4`);
    Object.defineProperty(file, `size`, { value: S2S_MESSAGE_BYTES_MAX + 1 });
    return file;
};
const ON_LAPTOP = { name: `plan.pdf`, size: 9, source: { kind: `computer`, computer: `ada-laptop`, path: `/home/ada/plan.pdf` } } as const;

beforeEach(() => {
    start.mockReset().mockResolvedValue(job({ state: `sending` }));
    list.mockReset().mockResolvedValue({ sends: [job({ message: { id: `0190a5b2-0000-7000-8000-000000000001`, thread: `t-1` } })] });
    upload.mockReset().mockImplementation(async (_key, file, { onProgress }) => onProgress(file.size));
});
afterEach(() => forgetOperations());

it(`puts what is here into the sandbox, and hands it that and the file on the laptop with the words`, async () => {
    const composer = composing();
    composer.text.value = `Both of them`;
    composer.addFiles([film(), ON_LAPTOP]);
    expect(await composer.send()).toEqual({ state: `queued`, thread: `t-1` });
    const [key, file, { query }] = upload.mock.calls[0]!;
    expect([upload.mock.calls.length, key, file.name, query.total]).toEqual([1, `POST /sends/upload`, `film.mp4`, String(S2S_MESSAGE_BYTES_MAX + 1)]);
    expect(start.mock.calls[0]?.[0]).toEqual({
        sources: [{ kind: `upload`, upload: query.upload, name: `film.mp4` }, ON_LAPTOP.source],
        to: { kind: `contact`, contact: `c-desk`, text: `Both of them`, thread: `t-1` },
    });
    expect([composer.text.value, composer.files.value.length]).toEqual([``, 0]);
});

it(`keeps the words and the files of one that failed, and says why`, async () => {
    list.mockResolvedValue({ sends: [job({ state: `failed`, error: `ada-laptop is asleep.` })] });
    const composer = composing();
    composer.text.value = `Both of them`;
    composer.addFiles([ON_LAPTOP]);
    await composer.send();
    expect([composer.failure.value?.detail, composer.text.value, composer.files.value.map(({ name }) => name)]).toEqual([`ada-laptop is asleep.`, `Both of them`, [`plan.pdf`]]);
});

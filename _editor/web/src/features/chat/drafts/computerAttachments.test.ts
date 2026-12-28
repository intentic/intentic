import { ATTACHMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import type { SendJob } from "@intentic/sandbox-contract/schemas/sends";
import { ref } from "vue";
import type { ProcedureInput } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import type { PendingAttachment } from "./useChatAttachments";

// Files of a connected computer staged for a turn: the sandbox fetches each into its Downloads, and the turn reads it there.

const PLAN = { computer: `ada-laptop`, path: `/home/ada/plan.pdf`, name: `plan.pdf`, size: 9 };
const job = (over: Partial<SendJob>): SendJob => ({ id: `job-1`, state: `sending`, names: [`plan.pdf`], sentBytes: 0, startedAt: 0, ...over });

const start = jest.fn<(input: ProcedureInput<`sends.start`>) => Promise<SendJob>>(async () => job({}));
const list = jest.fn<() => Promise<{ sends: SendJob[] }>>();
const stop = jest.fn<(input: ProcedureInput<`sends.stop`>, options?: { context?: { at?: string } }) => Promise<{ ok: true }>>(async () => ({
    ok: true,
}));
const deleted = jest.fn<(input: ProcedureInput<`workspace.delete`>) => Promise<{ ok: true }>>(async () => ({ ok: true }));
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: fakeSandboxRpc({ sends: { start, list, stop }, workspace: { delete: deleted } }),
}));
jest.doMock(`../../../app/storage/activeSandbox`, () => ({ activeSandboxId: ref(`box`) }));
const { useChatAttachments } = await import(`./useChatAttachments`);

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
const composer = (at?: string) => {
    const attachments = ref<PendingAttachment[]>([]);
    return { attachments, ...useChatAttachments({ attachments, connected: ref(true), at: ref(at) }) };
};
const shown = (staged: readonly PendingAttachment[]): unknown[] => staged.map(({ name, path, status, error }) => ({ name, path, status, error }));

beforeEach(() => {
    for (const each of [start, list, stop, deleted]) {
        each.mockClear();
    }
});

it(`stages one, names its place once it is in Downloads, and leaves the file there when its chip is taken off`, async () => {
    list.mockResolvedValue({ sends: [job({ state: `sent`, paths: [`downloads/plan (1).pdf`] })] });
    const { attachments, attachComputerFiles, remove } = composer();
    attachComputerFiles([PLAN]);
    expect(attachments.value.map(({ name, status }) => [name, status])).toEqual([[`plan.pdf`, `uploading`]]);
    await settle();
    expect(start.mock.calls[0]?.[0]).toEqual({ sources: [{ kind: `computer`, computer: `ada-laptop`, path: PLAN.path }], to: { kind: `here` } });
    expect(shown(attachments.value)).toEqual([{ name: `plan.pdf`, path: `downloads/plan (1).pdf`, status: `done`, error: undefined }]);
    remove(attachments.value[0]!);
    expect([attachments.value, deleted.mock.calls]).toEqual([[], []]);
    // One uploaded for this message alone goes with its chip.
    attachments.value = [{ id: `a`, name: `a.txt`, path: `${ATTACHMENTS_DIR}/one/a.txt`, status: `done`, progress: 1 }];
    remove(attachments.value[0]!);
    expect(deleted.mock.calls[0]?.[0]).toEqual({ path: `${ATTACHMENTS_DIR}/one` });
});

it(`says why one did not come, and stops one taken off on its way`, async () => {
    list.mockResolvedValue({ sends: [job({ state: `failed`, error: `ada-laptop is asleep.` })] });
    const { attachments, attachComputerFiles, remove } = composer();
    attachComputerFiles([PLAN]);
    await settle();
    expect(attachments.value.map(({ status, error }) => [status, error])).toEqual([[`failed`, `ada-laptop is asleep.`]]);
    list.mockReturnValue(new Promise(() => undefined));
    attachComputerFiles([PLAN]);
    await settle();
    remove(attachments.value[1]!);
    expect(stop.mock.calls).toEqual([[{ id: `job-1` }, { context: { at: `box` } }]]);
});

it(`takes them for the sandbox on screen alone, whose computers they are`, () => {
    expect([composer(), composer(`box`), composer(`elsewhere`)].map(({ takesComputerFiles }) => takesComputerFiles.value)).toEqual([
        true,
        true,
        false,
    ]);
});

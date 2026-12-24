import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { inSetup } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

// Pins which calls a drop makes beside its writes: a sandbox's daemon is asked what is unchanged, takes a big drop as
// one archive and installs the projects in it; a folder on this computer (the desktop app's sidecar) serves none of
// those, so its drop is the writes alone.

const sandboxJson = jest.fn((path: string, init?: RequestInit) =>
    Promise.resolve(path === `/workspace/upload-diff` ? { skip: [] } : { ok: true as const, method: init?.method }),
);
const sandboxUpload = jest.fn((path: string, body: Blob, options?: { readonly signal?: AbortSignal; readonly whole?: boolean }) =>
    Promise.resolve(void [path, body, options]),
);
jest.doMock(`../../../../client/sandbox/sandboxClient`, () => ({
    sandboxJson,
    sandboxUpload,
    sandboxRequest: () => Promise.reject(new Error(`sandboxRequest is not this suite's`)),
    sandboxError: (response: Response) => new Error(String(response.status)),
    sandboxBlob: () => Promise.reject(new Error(`sandboxBlob is not this suite's`)),
}));
const install = jest.fn((input: { readonly dirs: readonly string[] }) => Promise.resolve({ queued: [...input.dirs] }));
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ workspace: { install } }) }));

const { setDaemonRoutes } = await import(`../../../../client/sandbox/useDaemonRoutes`);
const { useUploadQueue } = await import(`./useUploadQueue`);
const { default: UploadProgressBody } = await import(`./UploadProgressBody.vue`);
const { workspaceView } = await import(`../../../../app/workspaceScope`);

// The routes the sidecar's hello names for a folder window (local-files procedures.ts): the write, and no helper.
const FOLDER_ROUTES = [`POST /workspace/upload`, `GET /workspace/raw`, `workspace.tree`, `workspace.children`, `workspace.move`];

// A dropped project past the archive threshold: a manifest and 24 files beside it.
const PROJECT = [
    { path: `shop/package.json`, file: new File([`{"name":"shop"}`], `package.json`) },
    ...Array.from({ length: 24 }, (_, index) => ({ path: `shop/f${index}.txt`, file: new File([`f${index}`], `f${index}.txt`) })),
];

const mount = mounting();
const uploadQueue = () => inSetup(useUploadQueue, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient: new QueryClient() })] }).result;

// The paths a drop asked the backend about, beside its per-file writes.
const helperCalls = (): string[] => [...sandboxJson.mock.calls.map(([path]) => path), ...install.mock.calls.map(() => `workspace.install`)];
// Each write's route, without its query.
const writes = (): string[] => sandboxUpload.mock.calls.map(([path]) => path.split(`?`)[0] ?? path);

beforeEach(() => {
    resetSandboxScope();
    sandboxJson.mockClear();
    sandboxUpload.mockClear();
    install.mockClear();
});

describe(`a drop`, () => {
    it(`onto a folder of this computer is its writes alone, every file one of them, and offers no install`, async () => {
        setDaemonRoutes(FOLDER_ROUTES, undefined, `folder`);
        const queue = uploadQueue();
        await queue.enqueue(``, PROJECT);
        await waitFor(() => expect([queue.finished.value, queue.installSettled.value]).toEqual([true, true]));
        expect([helperCalls(), writes(), queue.doneCount.value, queue.setupProjects.value]).toEqual([[], Array.from({ length: 25 }, () => `/workspace/upload`), 25, []]);
    });

    it(`onto a sandbox asks what is unchanged, sends the project as one archive and installs it`, async () => {
        setDaemonRoutes(undefined);
        const queue = uploadQueue();
        queue.setInstallAfterUpload(true);
        await queue.enqueue(``, PROJECT);
        await waitFor(() => expect([queue.finished.value, queue.installSettled.value]).toEqual([true, true]));
        expect([helperCalls(), writes(), sandboxUpload.mock.calls[0]?.[2]?.whole, install.mock.calls]).toEqual([
            [`/workspace/upload-diff`, `workspace.install`],
            [`/workspace/upload-archive`],
            true,
            [[{ dirs: [`shop`] }]],
        ]);
    });

    it(`of many files goes as archives of at most 200, and the card counts every one in and out`, async () => {
        setDaemonRoutes(undefined);
        const queue = uploadQueue();
        queue.setInstallAfterUpload(false);
        const many = Array.from({ length: 450 }, (_, index) => ({ path: `marketing/${index % 50}/${index}.mp4`, file: new File([`x`], `${index}.mp4`) }));
        await queue.enqueue(``, many);
        await waitFor(() => expect(queue.finished.value).toBe(true));
        expect([writes(), queue.doneCount.value, queue.bytesDone.value, queue.groups.value]).toEqual([
            Array.from({ length: 3 }, () => `/workspace/upload-archive`),
            450,
            450,
            [{ name: `marketing`, total: 450, done: 450, failed: 0 }],
        ]);
    });

    it(`whose archive fails sends that chunk file by file, and the card ends with every file landed once`, async () => {
        setDaemonRoutes(undefined);
        sandboxUpload.mockImplementationOnce(() => Promise.reject(new Error(`a file changed on disk`)));
        const queue = uploadQueue();
        queue.setInstallAfterUpload(false);
        await queue.enqueue(``, PROJECT);
        await waitFor(() => expect(queue.finished.value).toBe(true));
        expect([writes(), queue.doneCount.value, queue.failedCount.value, queue.bytesDone.value]).toEqual([
            [`/workspace/upload-archive`, ...Array.from({ length: 25 }, () => `/workspace/upload`)],
            25,
            0,
            PROJECT.reduce((sum, entry) => sum + entry.file.size, 0),
        ]);
    });

    it(`that cannot be queued says why on the card instead of leaving rows spinning`, async () => {
        setDaemonRoutes(undefined);
        const queue = uploadQueue();
        const unreadable = { path: `broken.txt`, file: undefined as unknown as File };
        await queue.enqueue(``, [unreadable]);
        expect([queue.startError.value !== undefined, queue.fileCount.value, queue.preparing.value, writes()]).toEqual([true, 0, 0, []]);
    });
});

// A write that stays in flight until its signal is aborted, failing then as an aborted request does, and says whether
// it was.
const heldWrite = () => {
    let aborted = false;
    sandboxUpload.mockImplementationOnce(
        (_path, _body, options) =>
            new Promise<undefined>((_resolve, reject) => {
                options?.signal?.addEventListener(`abort`, () => {
                    aborted = true;
                    reject(new Error(`aborted`));
                });
            }),
    );
    return { cut: () => aborted };
};

const fileAt = (name: string) => ({ path: name, file: new File([name], name) });

// Retiring the card restarts the queue, which aborts whatever is in flight; only the queue knows whether something is.
describe(`the import card's retirement`, () => {
    beforeEach(() => {
        jest.useFakeTimers();
        setDaemonRoutes(undefined);
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    // The card's body used to time this itself, and its countdown outlived the finish it was for.
    it(`never cuts short a drop made while the last one's card was counting down`, async () => {
        const queue = uploadQueue();
        mount(UploadProgressBody, {}, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient: new QueryClient() })] });
        queue.setInstallAfterUpload(false);
        await queue.enqueue(``, [fileAt(`a.txt`)]);
        await waitFor(() => expect([queue.finished.value, queue.installSettled.value]).toEqual([true, true]));
        jest.advanceTimersByTime(2_000);
        const second = heldWrite();
        void queue.enqueue(``, [fileAt(`b.txt`)]);
        await waitFor(() => expect(writes()).toHaveLength(2));
        jest.advanceTimersByTime(10_000);
        expect([second.cut(), queue.finished.value, queue.fileCount.value]).toEqual([false, false, 1]);
    });

    it(`keeps a card with a failure on it until it is dismissed`, async () => {
        sandboxUpload.mockImplementation(() => Promise.reject(new Error(`disk full`)));
        try {
            const queue = uploadQueue();
            mount(UploadProgressBody, {}, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient: new QueryClient() })] });
            queue.setInstallAfterUpload(false);
            void queue.enqueue(``, [fileAt(`a.txt`)]);
            // Each retry backs off on the clock before the file is given up on.
            await waitFor(async () => {
                jest.advanceTimersByTime(10_000);
                await Promise.resolve();
                expect(queue.finished.value).toBe(true);
            });
            jest.advanceTimersByTime(60_000);
            expect([queue.finished.value, queue.failedCount.value]).toEqual([true, 1]);
        } finally {
            sandboxUpload.mockImplementation((path, body, options) => Promise.resolve(void [path, body, options]));
        }
    });
});

describe(`the copy the upload queue writes into`, () => {
    // The workspace page writes its URL's scope whenever it mounts, a fresh object for `?agent=` each time.
    it(`is not switched by the same scope written again, and is by another`, async () => {
        setDaemonRoutes(undefined);
        workspaceView.value = { agent: `c-1` };
        const queue = uploadQueue();
        const write = heldWrite();
        void queue.enqueue(``, [fileAt(`a.txt`)]);
        await waitFor(() => expect(writes()).toHaveLength(1));
        workspaceView.value = { agent: `c-1` };
        expect([write.cut(), queue.fileCount.value]).toEqual([false, 1]);
        workspaceView.value = { agent: `c-2` };
        expect([write.cut(), queue.fileCount.value]).toEqual([true, 0]);
    });
});

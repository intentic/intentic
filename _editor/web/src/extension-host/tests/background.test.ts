import { STATE_DIR } from "@intentic/constants";
import type { IntenticApi } from "@intentic/extension-api";
import { conversions, resetSandboxScope, sandboxDocument, sandboxLedger, sandboxPoll } from "@intentic/extension-api";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";

// The background pair (extension-api/src/background.ts), tested from here since the SDK ships no test harness of its
// own. Each rule below is invisible in the code that breaks it: a tile says something untrue, the console fills with
// unhandled rejections, or a file lands in the wrong workspace.

const flush = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};

// The smallest api a poll or a ledger touches. `reachable` is a field so a test can take the daemon away.
// `onDidChangeFiles` is present only when a test asks for it (`watching: true`): an older host lacks it, so a test that
// omits it also checks that a poll still runs on its timer.
// `refused` fails the typed file read the ledger writes from, the way a refused or unreachable read does.
const fakeApi = (
    over: { reachable?: boolean; file?: unknown; refused?: boolean; watching?: boolean; write?: (path: string, body: string) => void } = {},
) => {
    const written: { path: string; body: string }[] = [];
    const listeners = new Set<(paths: readonly string[]) => void>();
    const api = {
        sandbox: {
            reachable: () => over.reachable !== false,
            rpc: {
                workspace: {
                    file: async () => {
                        if (over.refused === true) {
                            throw new Error(`refused`);
                        }
                        return over.file === undefined ? { present: false } : { present: true, content: JSON.stringify(over.file) };
                    },
                },
            },
        },
        workspace: {
            readJson: () => Promise.resolve(over.file),
            write: (path: string, body: string) => {
                written.push({ path, body });
                over.write?.(path, body);
                return Promise.resolve();
            },
            ...(over.watching === true
                ? {
                      onDidChangeFiles: (listener: (paths: readonly string[]) => void) => {
                          listeners.add(listener);
                          return { dispose: () => void listeners.delete(listener) };
                      },
                  }
                : {}),
        },
    } as unknown as IntenticApi;
    // What the host does when the daemon reports a write under one of this extension's declared paths.
    const writeLanded = (paths: readonly string[] = [`${STATE_DIR}/config/approvals/one.json`]): void => {
        for (const listener of listeners) {
            listener(paths);
        }
    };
    return { api, written, writeLanded, watchers: () => listeners.size };
};

beforeEach(() => {
    resetSandboxScope();
    jest.useRealTimers();
});

describe(`sandboxPoll`, () => {
    it(`reads once on start and then on the interval, and stops when disposed`, async () => {
        jest.useFakeTimers();
        const { api } = fakeApi();
        const read = jest.fn(async () => `answer`);
        const poll = sandboxPoll({ host: () => api, everyMs: 1_000, initial: () => ``, read });

        const running = poll.start();
        await flush();
        expect(read).toHaveBeenCalledTimes(1);
        expect(poll.state.value).toBe(`answer`);

        await advanceTimersByTimeAsync(2_000);
        expect(read).toHaveBeenCalledTimes(3);

        running.dispose();
        await advanceTimersByTimeAsync(5_000);
        expect(read).toHaveBeenCalledTimes(3);
    });

    it(`asks nothing of an unreachable daemon`, async () => {
        const { api } = fakeApi({ reachable: false });
        const read = jest.fn(async () => `answer`);
        const poll = sandboxPoll({ host: () => api, everyMs: 60_000, initial: () => ``, read });

        poll.refresh();
        await flush();

        expect(read).not.toHaveBeenCalled();
    });

    it(`runs independent polls through one global read lane, a poll waiting for it reading once however often it was asked`, async () => {
        const { api } = fakeApi();
        const held = Promise.withResolvers<string>();
        const first = sandboxPoll({ host: () => api, everyMs: 60_000, initial: () => ``, read: () => held.promise });
        const secondRead = jest.fn(async () => `second`);
        const second = sandboxPoll({ host: () => api, everyMs: 60_000, initial: () => ``, read: secondRead });

        first.refresh();
        for (let ask = 0; ask < 3; ask++) {
            second.refresh();
        }
        await flush();
        expect(secondRead).not.toHaveBeenCalled();

        held.resolve(`first`);
        await flush();
        expect(secondRead).toHaveBeenCalledTimes(1);
    });

    it(`runs one trailing read when triggers land during an active read`, async () => {
        const { api } = fakeApi();
        let releaseFirst = (): void => {};
        const read = jest.fn(async () => {
            if (read.mock.calls.length === 1) {
                await new Promise<void>((resolve) => {
                    releaseFirst = resolve;
                });
            }
            return `answer-${read.mock.calls.length}`;
        });
        const poll = sandboxPoll({ host: () => api, everyMs: 60_000, initial: () => ``, read });

        poll.refresh();
        await flush();
        poll.refresh();
        poll.refresh();
        poll.refresh();
        releaseFirst();
        await flush();

        expect(read).toHaveBeenCalledTimes(2);
        expect(poll.state.value).toBe(`answer-2`);
    });

    // `host()` throws until activate() binds one, and this runs detached on a timer, so a throw here would be an
    // unhandled rejection in an otherwise fine app.
    it(`survives a host that is not bound yet`, async () => {
        const poll = sandboxPoll({
            host: () => {
                throw new Error(`host() called before activate()`);
            },
            everyMs: 60_000,
            initial: () => `initial`,
            read: async () => `answer`,
        });

        poll.refresh();
        await flush();

        expect(poll.state.value).toBe(`initial`);
    });

    it(`keeps the last good answer when a read fails: "we could not ask" is not "there is nothing there"`, async () => {
        const { api } = fakeApi();
        let fail = false;
        const poll = sandboxPoll({
            host: () => api,
            everyMs: 60_000,
            initial: () => ``,
            read: async () => {
                if (fail) {
                    throw new Error(`daemon refused`);
                }
                return `answer`;
            },
        });

        poll.refresh();
        await flush();
        fail = true;
        poll.refresh();
        await flush();

        expect(poll.state.value).toBe(`answer`);
    });

    // The reported bug's shape, at the primitive: an answer for the box the reader has left must not become the box
    // they are on.
    it(`drops an answer that arrives after a sandbox switch`, async () => {
        const { api } = fakeApi();
        let answer = (): void => {};
        const poll = sandboxPoll({
            host: () => api,
            everyMs: 60_000,
            initial: () => `initial`,
            read: async () =>
                new Promise<string>((resolve) => {
                    answer = () => resolve(`the box we just left`);
                }),
        });

        poll.refresh();
        await flush();
        resetSandboxScope();
        answer();
        await flush();

        expect(poll.state.value).toBe(`initial`);
    });

    // The bug this pair was supposed to prevent and did not: the badge said six after the queue was emptied. Every
    // input to a drafts count is a write under a path the manifest declares, and the host was already pushing that
    // write.
    it(`re-reads when one of the extension's declared files is written, without waiting out the interval`, async () => {
        jest.useFakeTimers();
        const { api, writeLanded } = fakeApi({ watching: true });
        const read = jest.fn(async () => `answer`);
        const poll = sandboxPoll({ host: () => api, everyMs: 600_000, initial: () => ``, read });

        const running = poll.start();
        await flush();
        expect(read).toHaveBeenCalledTimes(1);

        writeLanded();
        await advanceTimersByTimeAsync(1_000);
        expect(read).toHaveBeenCalledTimes(2);

        running.dispose();
    });

    // A run writing a result file per story, a publish rewriting a staging tree: one logical event, many frames. The
    // widest badge scan in the workspace must not be re-run per frame.
    it(`coalesces a burst of writes into one read`, async () => {
        jest.useFakeTimers();
        const { api, writeLanded } = fakeApi({ watching: true });
        const read = jest.fn(async () => `answer`);
        const poll = sandboxPoll({ host: () => api, everyMs: 600_000, immediate: false, initial: () => ``, read });

        const running = poll.start();
        for (let frame = 0; frame < 5; frame++) {
            writeLanded();
            await advanceTimersByTimeAsync(50);
        }
        await advanceTimersByTimeAsync(1_000);

        expect(read).toHaveBeenCalledTimes(1);
        running.dispose();
    });
});

describe(`sandboxLedger`, () => {
    // The safe direction: bad bookkeeping may light a badge that should have been quiet, and must never hide one that
    // should have been lit.
    it(`drops entries that are not marks rather than trusting them`, async () => {
        const { api } = fakeApi({ file: { good: `digest`, count: 7, nested: { a: 1 }, missing: null } });

        expect(await sandboxLedger(() => api, `seen.json`).read()).toEqual({ good: `digest` });
    });

    it(`marks entries in beside what is already there`, async () => {
        const { api, written } = fakeApi({ file: { first: `one` } });

        await sandboxLedger(() => api, `seen.json`).mark({ second: `two` });

        expect(JSON.parse(written[0]?.body ?? `{}`)).toEqual({ first: `one`, second: `two` });
    });

    it(`replaces the whole ledger when asked, so keys that went out of scope drop out`, async () => {
        const { api, written } = fakeApi({ file: { old: `run`, kept: `run` } });

        await sandboxLedger(() => api, `seen.json`).replace({ kept: `run` });

        expect(JSON.parse(written[0]?.body ?? `{}`)).toEqual({ kept: `run` });
    });

    // `readJson` answers a refused read as absent; a write computed from that would replace every acknowledgement.
    it(`refuses to write over a ledger it could not read`, async () => {
        const { api, written } = fakeApi({ refused: true });

        await expect(sandboxLedger(() => api, `seen.json`).mark({ second: `two` })).rejects.toThrow(`refused`);
        expect(written).toEqual([]);
    });

    // The daemon pushes every workspace write to every connected browser as a change, so a ledger rewriting itself on every
    // open would cost all of them a refetch for identical content.
    it(`writes nothing when nothing moved, and still counts it as landed`, async () => {
        const { api, written } = fakeApi({ file: { first: `one` } });
        const ledger = sandboxLedger(() => api, `seen.json`);

        expect(await ledger.mark({ first: `one` })).toBe(true);
        await ledger.replace({ first: `one` });

        expect(written).toEqual([]);
    });

    // The one place in an extension's background work that damages state on disk across a switch: reading one
    // workspace's acknowledgements and writing them into the tree of the workspace the owner has moved to.
    it(`does not write into the workspace the owner switched to mid-operation`, async () => {
        let release = (): void => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const written: string[] = [];
        const api = {
            sandbox: {
                reachable: () => true,
                rpc: {
                    workspace: {
                        file: async () => {
                            await held;
                            return { present: false };
                        },
                    },
                },
            },
            workspace: {
                write: (path: string) => {
                    written.push(path);
                    return Promise.resolve();
                },
            },
        } as unknown as IntenticApi;

        const marking = sandboxLedger(() => api, `seen.json`).mark({ first: `one` });
        resetSandboxScope();
        release();

        // …and says so, so the caller does not clear a badge that now belongs to a different workspace.
        expect(await marking).toBe(false);
        expect(written).toEqual([]);
    });
});

describe(`sandboxDocument`, () => {
    const NOTES = `${STATE_DIR}/local/runtime/extensions/notes/notes.json`;
    interface Notes {
        readonly items: readonly string[];
    }
    const parse = (raw: unknown): Notes | undefined => {
        const items = (raw as { items?: unknown } | null)?.items;
        return Array.isArray(items) && items.every((item) => typeof item === `string`) ? { items } : undefined;
    };
    const notes = (api: IntenticApi) =>
        sandboxDocument<Notes>(() => api, NOTES, {
            parse,
            fallback: () => ({ items: [] }),
            history: [conversions.rename(`entries`, `items`)],
        });

    test(`a file an earlier version of the extension wrote reads as today's shape`, async () => {
        const { api } = fakeApi({ file: { entries: [`a`, `b`] } });
        expect(await notes(api).read()).toEqual({ items: [`a`, `b`] });
    });

    test(`an update keeps what a newer version of the extension put in the file`, async () => {
        const { api, written } = fakeApi({ file: { items: [`a`], pinned: [`a`] } });
        expect(await notes(api).update((current) => ({ items: [...current.items, `b`] }))).toBe(true);
        expect(written.map(({ body }) => JSON.parse(body) as unknown)).toEqual([{ items: [`a`, `b`], pinned: [`a`] }]);
    });

    test(`a file this version cannot read is never written over`, async () => {
        const { api, written } = fakeApi({ file: { items: [7] } });
        expect(await notes(api).read()).toEqual({ items: [] });
        await expect(notes(api).update(() => ({ items: [`fresh`] }))).rejects.toThrow(
            `${NOTES} holds what this version of the extension cannot read; it is left as it is`,
        );
        expect(written).toEqual([]);
    });

    test(`two handles on one file queue behind each other, so neither update is lost`, async () => {
        const disk = { file: { items: [] as string[] } as unknown };
        const { api } = fakeApi({
            get file() {
                return disk.file;
            },
            write: (_path, body) => {
                disk.file = JSON.parse(body) as unknown;
            },
        });
        await Promise.all([
            notes(api).update((current) => ({ items: [...current.items, `a`] })),
            notes(api).update((current) => ({ items: [...current.items, `b`] })),
        ]);
        expect(disk.file).toEqual({ items: [`a`, `b`] });
    });
});

import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import type { SharedConversation } from "@intentic/sandbox-contract/schemas/share";
import type { ShareLink } from "@intentic/sandbox-contract/schemas/share-link";
import { describe, expect, test } from "bun:test";
import { sharedAlready } from "./sharedAlready";

const link = (id: string, source: ShareLink[`source`], createdAt: number, state: ShareLink[`state`] = `live`): ShareLink =>
    ({ id, title: id, source, url: `https://x/${id}`, state, createdAt }) as ShareLink;
const page = (id: string, conversationId: string, sharedAt: number): SharedConversation =>
    ({ id, conversationId, title: id, url: `https://p/${id}`, sharedAt }) as SharedConversation;

describe(`what a source is shared as already`, () => {
    test(`a conversation's links and pages, newest first, and nothing of another's`, () => {
        const got = sharedAlready(
            { kind: `conversation`, conversationId: `c1`, detail: `messages` },
            [link(`l1`, { kind: `conversation`, conversationId: `c1`, detail: `messages` }, 1), link(`l2`, { kind: `conversation`, conversationId: `c2`, detail: `messages` }, 5)],
            { pages: [page(`p1`, `c1`, 3), page(`p2`, `c2`, 4)] },
        );
        expect(got.map((row) => `${row.kind}:${row.id}`)).toEqual([`page:p1`, `link:l1`]);
    });

    test(`a file's links by path and kind, never a removed one or a page`, () => {
        const got = sharedAlready(
            { kind: `file`, path: `a.md` },
            [
                link(`l1`, { kind: `file`, path: `a.md` }, 1),
                link(`l2`, { kind: `folder`, path: `a.md` }, 2),
                link(`l3`, { kind: `file`, path: `a.md` }, 3, `removed`),
            ],
            { pages: [page(`p1`, `a.md`, 3)] },
        );
        expect(got.map((row) => row.id)).toEqual([`l1`]);
    });

    test(`nothing while the source is not known`, () => {
        expect(sharedAlready(undefined, [link(`l1`, { kind: `file`, path: `a` }, 1)])).toEqual([]);
    });

    test(`a file live in public/ beside its snapshots, updatable unless it sits there itself`, () => {
        const outbox = { url: `https://o`, files: [{ path: `a.md`, size: 1, modifiedAt: 4, url: `https://o/a.md` }] };
        const got = sharedAlready({ kind: `file`, path: `docs/a.md` }, [link(`l1`, { kind: `file`, path: `docs/a.md` }, 1)], { outbox });
        expect(got.map((row) => [row.kind, row.id, row.url, row.updatable])).toEqual([
            [`outbox`, `a.md`, `https://o/a.md`, true],
            [`link`, `l1`, `https://x/l1`, true],
        ]);
        expect(sharedAlready({ kind: `file`, path: `public/a.md` }, [], { outbox })[0]?.updatable).toBe(false);
    });

    test(`an app by its forwarded port alone, with nothing to update`, () => {
        const ports = [{ port: 3000, forwarded: true, title: `vite`, previewUrl: `https://port` }] as PortSummary[];
        const got = sharedAlready({ kind: `app`, port: 3000 }, [link(`l1`, { kind: `file`, path: `a` }, 1)], { ports });
        expect(got).toEqual([expect.objectContaining({ kind: `port`, id: `3000`, url: `https://port`, updatable: false })]);
    });
});

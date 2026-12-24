import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import type { ShareLink } from "@intentic/sandbox-contract/schemas/share-link";
import { describe, expect, test } from "bun:test";
import { sharedAlready } from "./sharedAlready";

const link = (id: string, source: ShareLink[`source`], createdAt: number, state: ShareLink[`state`] = `live`): ShareLink =>
    ({ id, title: id, source, url: `https://x/${id}`, state, createdAt }) as ShareLink;

describe(`what a source is shared as already`, () => {
    test(`a conversation's links, newest first, each Live or a Snapshot by who keeps it, and nothing of another's`, () => {
        const of = (conversationId: string) => ({ kind: `conversation`, conversationId, detail: `messages` }) as const;
        const got = sharedAlready(of(`c1`), [link(`l1`, of(`c1`), 1), { ...link(`l3`, of(`c1`), 3), keptBy: `sandbox` }, link(`l2`, of(`c2`), 5)]);
        expect(got.map((row) => [row.id, row.how])).toEqual([
            [`l3`, `live`],
            [`l1`, `snapshot`],
        ]);
    });

    test(`a file's links by path and kind, never a removed one`, () => {
        const got = sharedAlready({ kind: `file`, path: `a.md` }, [
            link(`l1`, { kind: `file`, path: `a.md` }, 1),
            link(`l2`, { kind: `folder`, path: `a.md` }, 2),
            link(`l3`, { kind: `file`, path: `a.md` }, 3, `removed`),
        ]);
        expect(got.map((row) => row.id)).toEqual([`l1`]);
    });

    test(`nothing while the source is not known`, () => {
        expect(sharedAlready(undefined, [link(`l1`, { kind: `file`, path: `a` }, 1)])).toEqual([]);
    });

    test(`a file live in public/ beside its links, updatable unless it sits there itself`, () => {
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

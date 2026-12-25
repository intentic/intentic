import type { ShareLink } from "@intentic/sandbox-contract/schemas/share-link";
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
});

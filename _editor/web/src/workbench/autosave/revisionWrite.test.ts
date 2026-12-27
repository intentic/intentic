import { type AccessProfile, AccessProfileConflictSchema } from "@intentic/sandbox-contract/schemas/access-profiles";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { type RevisionWrite, type Standing, writeOnRevision } from "./revisionWrite";

// A write names the revision its draft was made from; refused as stale, it is moved onto the copy the refusal hands back
// and sent once more, and says which of the reader's changes replaced one made elsewhere.

interface Draft {
    original: string;
    label: string;
    folders: string[];
    brief: string;
}

const draftOf = (held: AccessProfile): Draft => ({ original: held.id, label: held.label ?? held.id, folders: [...(held.areas ?? [])], brief: held.brief ?? `` });
const access = (change: Partial<AccessProfile> = {}): AccessProfile => ({ id: `support`, label: `Support`, areas: [`web/support/`], ...change });
const stale = (current?: AccessProfile & { revision: string }): SandboxHttpError =>
    new SandboxHttpError(409, `this shared access changed since it was read`, {}, current === undefined ? { reason: `stale` } : { reason: `stale`, current });

// A daemon holding one shared access at one revision, refusing a write that names another, as the contract says it does.
const daemon = (stored: AccessProfile & { revision: string }) => {
    const sent: { draft: Draft; revision: string | undefined }[] = [];
    let held = stored;
    let next = 1;
    const write: RevisionWrite<Draft, AccessProfile & { revision: string }> = {
        conflict: AccessProfileConflictSchema,
        draftOf,
        send: async (draft, revision) => {
            sent.push({ draft: structuredClone(draft), revision });
            if (revision !== undefined && revision !== held.revision) {
                throw stale(held);
            }
            held = { id: draft.original, label: draft.label, areas: [...draft.folders], brief: draft.brief, revision: `r${next++}x` };
            return { base: draftOf(held), revision: held.revision };
        },
    };
    return { write, sent, held: () => held, moveTo: (moved: AccessProfile & { revision: string }) => void (held = moved) };
};

const opened = (stored: AccessProfile & { revision: string }): Standing<Draft> => ({ base: draftOf(stored), revision: stored.revision });

test(`a write made from the copy still stored lands as it is, once`, async () => {
    const box = daemon({ ...access(), revision: `r0` });
    const landed = await writeOnRevision({ ...draftOf(access()), brief: `Tickets` }, opened({ ...access(), revision: `r0` }), box.write);

    expect(box.sent).toEqual([{ draft: { ...draftOf(access()), brief: `Tickets` }, revision: `r0` }]);
    expect(landed).toEqual({ standing: { base: { ...draftOf(access()), brief: `Tickets` }, revision: `r1x` }, written: { ...draftOf(access()), brief: `Tickets` }, clashed: [] });
});

// The change made elsewhere is kept: the second write is the copy now stored with only the reader's change on it.
test(`a stale write is moved onto the copy now stored and sent once more, naming it`, async () => {
    const from = opened({ ...access(), revision: `r0` });
    const box = daemon({ ...access(), revision: `r0` });
    box.moveTo({ ...access({ areas: [`web/support/`, `docs/`] }), revision: `elsewhere` });

    const landed = await writeOnRevision({ ...draftOf(access()), brief: `Tickets` }, from, box.write);

    expect(box.sent.map(({ revision }) => revision)).toEqual([`r0`, `elsewhere`]);
    expect(box.held()).toMatchObject({ areas: [`web/support/`, `docs/`], brief: `Tickets` });
    expect(landed.clashed).toEqual([]);
    expect(landed.moved).toEqual({ stored: draftOf(access({ areas: [`web/support/`, `docs/`] })), from: from.base });
    expect(landed.standing.revision).toBe(box.held().revision);
    expect(landed.written).toEqual({ ...draftOf(access({ areas: [`web/support/`, `docs/`] })), brief: `Tickets` });
});

test(`says which of the reader's changes replaced one made elsewhere`, async () => {
    const box = daemon({ ...access(), revision: `r0` });
    box.moveTo({ ...access({ label: `Help desk`, brief: `Theirs` }), revision: `elsewhere` });

    const landed = await writeOnRevision({ ...draftOf(access()), label: `Customer care`, brief: `Theirs` }, opened({ ...access(), revision: `r0` }), box.write);

    expect(landed.clashed).toEqual([`label`]);
    expect(box.held()).toMatchObject({ label: `Customer care`, brief: `Theirs` });
});

// Retried once: a record that moves again under the second write is that write's failure, said as any other is.
test(`a second refusal is the write's failure`, async () => {
    const box = daemon({ ...access(), revision: `r0` });
    box.moveTo({ ...access(), revision: `elsewhere` });
    const send = box.write.send;
    let calls = 0;
    const racing: RevisionWrite<Draft, AccessProfile & { revision: string }> = {
        ...box.write,
        send: async (draft, revision) => {
            calls += 1;
            if (calls === 2) {
                box.moveTo({ ...access(), revision: `again` });
            }
            return send(draft, revision);
        },
    };

    await expect(writeOnRevision(draftOf(access()), opened({ ...access(), revision: `r0` }), racing)).rejects.toMatchObject({ status: 409 });
    expect(calls).toBe(2);
});

test(`a record removed meanwhile, or any other refusal, is not written again`, async () => {
    const refusals = [stale(), new SandboxHttpError(409, `taken`), new SandboxHttpError(403, `no`), new Error(`offline`)];
    for (const refusal of refusals) {
        let calls = 0;
        const write: RevisionWrite<Draft, AccessProfile & { revision: string }> = {
            conflict: AccessProfileConflictSchema,
            draftOf,
            send: () => {
                calls += 1;
                return Promise.reject(refusal);
            },
        };
        await expect(writeOnRevision(draftOf(access()), opened({ ...access(), revision: `r0` }), write)).rejects.toBe(refusal);
        expect(calls).toBe(1);
    }
});

// A sandbox that keeps no revisions lists none: the write names none and is taken as before.
test(`a draft whose copy carried no revision writes naming none`, async () => {
    const box = daemon({ ...access(), revision: `r0` });
    await writeOnRevision(draftOf(access()), { base: draftOf(access()), revision: undefined }, box.write);
    expect(box.sent.map(({ revision }) => revision)).toEqual([undefined]);
});

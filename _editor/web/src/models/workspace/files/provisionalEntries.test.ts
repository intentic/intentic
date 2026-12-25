import { resetSandboxScope } from "@intentic/extension-api";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import {
    awaitingListing,
    beingWritten,
    clearUnsettledUploads,
    dropProvisional,
    isLeaving,
    markFailed,
    markSettled,
    noteArriving,
    noteLeaving,
    provisionalAt,
    reconcileProvisional,
    withProvisionalEntries,
} from "./provisionalEntries";

/* The tree as the explorer draws it between a gesture and the walk that proves it happened: rows for what is arriving,
   no rows for what is leaving, and every one of them retired by the real listing rather than a timer. */

const file = (name: string, path: string): WorkspaceTreeEntry => ({ name, path, type: `file` });
const dir = (name: string, path: string): WorkspaceTreeEntry => ({ name, path, type: `dir`, children: [] });
const names = (entries: readonly WorkspaceTreeEntry[]): string[] => entries.map((entry) => entry.name);

afterEach(() => resetSandboxScope());

describe(`arrivals`, () => {
    it(`merges an arriving file into its directory, folders first then by name`, () => {
        noteArriving(`docs/notes.md`, { kind: `upload`, size: 12 });
        expect(names(withProvisionalEntries(`docs`, [file(`alpha.md`, `docs/alpha.md`), file(`zulu.md`, `docs/zulu.md`)]))).toEqual([
            `alpha.md`,
            `notes.md`,
            `zulu.md`,
        ]);
        expect(names(withProvisionalEntries(``, [file(`readme.md`, `readme.md`)]))).toEqual([`docs`, `readme.md`]);
    });

    it(`stands a directory up for a dropped folder that doesn't exist yet`, () => {
        noteArriving(`photos/trip/one.jpg`, { kind: `upload`, size: 3 });
        expect(names(withProvisionalEntries(``, []))).toEqual([`photos`]);
        expect(names(withProvisionalEntries(`photos`, []))).toEqual([`trip`]);
        expect(names(withProvisionalEntries(`photos/trip`, []))).toEqual([`one.jpg`]);
    });

    it(`draws a new folder as a folder, not as the file an upload would be`, () => {
        noteArriving(`src/generated`, { kind: `write`, type: `dir` });
        expect(withProvisionalEntries(`src`, [])[0]).toMatchObject({ name: `generated`, path: `src/generated`, type: `dir` });
    });

    it(`leaves a name the listing already has to the real entry`, () => {
        noteArriving(`docs/notes.md`, { kind: `upload`, size: 12 });
        const listed = [dir(`docs`, `docs`)];
        expect(withProvisionalEntries(``, listed)).toBe(listed);
    });
});

describe(`departures`, () => {
    it(`takes a leaving entry out of its directory's listing`, () => {
        noteLeaving(`src/old.ts`);
        expect(names(withProvisionalEntries(`src`, [file(`old.ts`, `src/old.ts`), file(`new.ts`, `src/new.ts`)]))).toEqual([`new.ts`]);
    });

    it(`says nothing about the folder a deleted file was in`, () => {
        noteLeaving(`src/old.ts`);
        expect(isLeaving(`src`)).toBe(false);
        expect(names(withProvisionalEntries(``, [dir(`src`, `src`)]))).toEqual([`src`]);
    });

    it(`swaps both rows for a rename, in one listing`, () => {
        noteLeaving(`src/old.ts`);
        noteArriving(`src/new.ts`, { kind: `write`, type: `file` });
        expect(names(withProvisionalEntries(`src`, [file(`old.ts`, `src/old.ts`)]))).toEqual([`new.ts`]);
    });
});

describe(`provisionalAt`, () => {
    it(`follows an upload from sending to landed`, () => {
        noteArriving(`docs/notes.md`, { kind: `upload`, size: 12 });
        expect(provisionalAt(`docs/notes.md`)).toMatchObject({ state: `arriving`, kind: `upload` });
        markSettled(`docs/notes.md`);
        expect(provisionalAt(`docs/notes.md`)).toMatchObject({ state: `landing` });
    });

    it(`keeps a settled departure leaving, since its row must stay gone until the listing agrees`, () => {
        noteLeaving(`a.txt`);
        markSettled(`a.txt`);
        expect(provisionalAt(`a.txt`)).toMatchObject({ state: `leaving` });
    });

    it(`shows a folder as still sending while any file under it is`, () => {
        noteArriving(`photos/one.jpg`, { kind: `upload`, size: 1 });
        noteArriving(`photos/two.jpg`, { kind: `upload`, size: 1 });
        markSettled(`photos/one.jpg`);
        expect(provisionalAt(`photos`)).toMatchObject({ state: `arriving` });
        markSettled(`photos/two.jpg`);
        expect(provisionalAt(`photos`)).toMatchObject({ state: `landing` });
    });
});

// What the tree's heal reads a moment after a write: only a write the daemon confirmed can be waiting on the listing.
describe(`awaitingListing`, () => {
    it(`waits on an arrival only once the daemon confirmed it, and no longer once the listing has it`, () => {
        noteArriving(`a copy.md`, { kind: `write` });
        expect(awaitingListing(`a copy.md`)).toBeUndefined();
        markSettled(`a copy.md`);
        expect(awaitingListing(`a copy.md`)).toBe(`arrival`);
        reconcileProvisional((path) => path === `a copy.md`);
        expect(awaitingListing(`a copy.md`)).toBeUndefined();
    });

    it(`waits on a departure until it is retired, and on nothing that was taken back`, () => {
        noteLeaving(`gone.md`);
        markSettled(`gone.md`);
        expect(awaitingListing(`gone.md`)).toBe(`departure`);
        noteArriving(`refused.md`, { kind: `write` });
        dropProvisional(`refused.md`);
        expect(awaitingListing(`refused.md`)).toBeUndefined();
    });
});

// What an open file asks before it reads itself: a read that overtakes the file's own move finds nothing under the new name.
describe(`beingWritten`, () => {
    it(`holds a renamed file, and one in a renamed folder, until the daemon has answered`, () => {
        noteLeaving(`draft.md`);
        noteArriving(`final.md`, { kind: `write` });
        noteArriving(`new`, { kind: `write`, type: `dir` });
        expect(beingWritten(`final.md`)).toBe(true);
        expect(beingWritten(`new/deep/a.md`)).toBe(true);
        markSettled(`final.md`);
        dropProvisional(`new`);
        expect(beingWritten(`final.md`)).toBe(false);
        expect(beingWritten(`new/deep/a.md`)).toBe(false);
    });

    it(`says nothing of a file beside the one being written, nor of an upload`, () => {
        noteArriving(`docs/new.md`, { kind: `write` });
        noteArriving(`docs/photo.jpg`, { kind: `upload` });
        expect(beingWritten(`docs/old.md`)).toBe(false);
        expect(beingWritten(`docs/photo.jpg`)).toBe(false);
    });
});

describe(`retiring against the listing`, () => {
    it(`drops the arrival the listing now has, and keeps the rest`, () => {
        noteArriving(`a.txt`, { kind: `upload`, size: 1 });
        noteArriving(`b.txt`, { kind: `upload`, size: 1 });
        markSettled(`a.txt`);
        reconcileProvisional((path) => path === `a.txt`);
        expect(provisionalAt(`a.txt`)).toBeUndefined();
        expect(provisionalAt(`b.txt`)).toMatchObject({ state: `arriving` });
    });

    it(`retires a departure only once the listing has stopped reporting it`, () => {
        noteLeaving(`a.txt`);
        reconcileProvisional((path) => path === `a.txt`);
        expect(isLeaving(`a.txt`)).toBe(true);
        reconcileProvisional(() => false);
        expect(isLeaving(`a.txt`)).toBe(false);
    });

    it(`keeps a departure the listing never reported, since absence there is not evidence of a delete`, () => {
        // The reconciled listing is the eager walk plus loaded lazy subtrees: an unexpanded folder, a path past the
        // walk's budget and the first load all read as absent, and retiring on that puts the deleted row back.
        noteLeaving(`unlisted/deep/a.txt`);
        reconcileProvisional(() => false);
        reconcileProvisional(() => false);
        expect(isLeaving(`unlisted/deep/a.txt`)).toBe(true);
    });

    it(`drops a folder placeholder once its last file is listed`, () => {
        noteArriving(`photos/one.jpg`, { kind: `upload`, size: 1 });
        reconcileProvisional(() => true);
        expect(provisionalAt(`photos`)).toBeUndefined();
        expect(withProvisionalEntries(``, [])).toEqual([]);
    });

    it(`takes back a refused write, leaving the listing as the whole truth again`, () => {
        noteLeaving(`src/old.ts`);
        noteArriving(`src/new.ts`, { kind: `write`, type: `file` });
        dropProvisional(`src/old.ts`);
        dropProvisional(`src/new.ts`);
        const listed = [file(`old.ts`, `src/old.ts`)];
        expect(withProvisionalEntries(`src`, listed)).toBe(listed);
    });

    it(`clears what never landed on a cancel, and keeps what did`, () => {
        noteArriving(`sent.txt`, { kind: `upload`, size: 1 });
        noteArriving(`stopped.txt`, { kind: `upload`, size: 1 });
        noteArriving(`broken.txt`, { kind: `upload`, size: 1 });
        markSettled(`sent.txt`);
        markFailed(`broken.txt`);
        clearUnsettledUploads();
        expect(provisionalAt(`sent.txt`)).toMatchObject({ state: `landing` });
        expect(provisionalAt(`stopped.txt`)).toBeUndefined();
        expect(provisionalAt(`broken.txt`)).toBeUndefined();
    });

    it(`leaves a tree write alone when the upload card is dismissed`, () => {
        noteArriving(`made.ts`, { kind: `write`, type: `file` });
        noteLeaving(`gone.ts`);
        clearUnsettledUploads();
        expect(provisionalAt(`made.ts`)).toMatchObject({ state: `arriving` });
        expect(isLeaving(`gone.ts`)).toBe(true);
    });
});

// A Commit pressed while the lit chip's message is still being written (queuedCommit.ts): it waits for the message, goes
// once the fill puts it in the box, and is dropped the moment what it was pressed for is gone.
import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import { queueStep, type QueueFacts } from "./queuedCommit";

const running: LandedMessageDraft = { startedAt: 0, steps: [] };
const waiting: QueueFacts = { queued: { origin: `a1`, view: {} }, lit: `a1`, draft: running, message: ``, boxIsYours: false };

describe(`queueStep`, () => {
    it(`says nothing when no commit is queued`, () => {
        expect(queueStep({ ...waiting, queued: undefined })).toBeUndefined();
    });

    it(`waits while the message is being written, and while a written one is still on its way to the box`, () => {
        expect(queueStep(waiting)).toEqual({ kind: `wait` });
        expect(queueStep({ ...waiting, draft: { ...running, outcome: `written` } })).toEqual({ kind: `wait` });
    });

    it(`fires once the chip's fill puts the message in the box`, () => {
        expect(queueStep({ ...waiting, message: `fix: cleanup`, draft: { ...running, outcome: `written` } })).toEqual({ kind: `fire` });
    });

    it(`drops the queue when the chip moves, the reader types, or the draft ends with nothing`, () => {
        expect(queueStep({ ...waiting, lit: `a2` })).toEqual({ kind: `drop`, why: `moved` });
        expect(queueStep({ ...waiting, lit: undefined })).toEqual({ kind: `drop`, why: `moved` });
        expect(queueStep({ ...waiting, message: `my own`, boxIsYours: true })).toEqual({ kind: `drop`, why: `typed` });
        expect(queueStep({ ...waiting, draft: { ...running, outcome: `failed` } })).toEqual({ kind: `drop`, why: `unwritten` });
        expect(queueStep({ ...waiting, draft: undefined })).toEqual({ kind: `drop`, why: `unwritten` });
    });
});

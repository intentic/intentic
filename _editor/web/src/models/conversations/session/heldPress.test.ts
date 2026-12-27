import { nextTick, ref } from "vue";
import type { PendingAttachment } from "../../../features/chat/drafts/useChatAttachments";
import { sandboxIs } from "../../../testing/sandboxAnswering";
import { HeldPress } from "./heldPress";

// A press the sandbox has to be there for: what lets it go, and what lets it go unmade.

const file = (status: PendingAttachment["status"]): PendingAttachment => ({ id: `a1`, name: `shot.png`, path: `a/shot.png`, status, progress: 0 });

const pressed = (attachments: PendingAttachment[] = []) => {
    const host = {
        box: ref<string | undefined>(),
        draft: ref(`the second one`),
        attachments: ref<PendingAttachment[]>(attachments),
        transcript: { editing: ref() },
    };
    const held = new HeldPress(host);
    const go = jest.fn();
    held.hold(go);
    return { host, held, go };
};

beforeEach(() => sandboxIs(`away`));
afterEach(() => sandboxIs(`idle`));

it(`goes once when the sandbox answers, and stands until then`, async () => {
    const { held, go } = pressed();
    expect(held.standing.value).toBe(true);
    expect(go).not.toHaveBeenCalled();

    sandboxIs(`online`);
    await nextTick();
    expect(held.standing.value).toBe(false);
    sandboxIs(`away`);
    await nextTick();
    sandboxIs(`online`);
    await nextTick();
    expect(go).toHaveBeenCalledTimes(1);
});

it.each([
    [`words typed since`, ({ host }) => (host.draft.value = `the second one, please`)],
    [`a file added`, ({ host }) => (host.attachments.value = [file(`done`)])],
    [`an edit put away`, ({ host }) => (host.transcript.editing.value = { id: 1, restore: ``, attachments: [] })],
    [`a switch to another sandbox`, ({ host }) => (host.box.value = `s2`)],
    [`Cancel`, ({ held }) => held.drop()],
] satisfies [string, (made: ReturnType<typeof pressed>) => void][])(`is let go unmade by %s`, async (_case, change) => {
    const made = pressed();
    change(made);
    expect(made.held.standing.value).toBe(false);
    sandboxIs(`online`);
    await nextTick();
    expect(made.go).not.toHaveBeenCalled();
});

it(`waits for its files too, and is let go by one that fails`, async () => {
    sandboxIs(`online`);
    const uploading = pressed([file(`uploading`)]);
    expect(uploading.held.standing.value).toBe(true);
    // The upload's own progress is a write to the chip it stands on, not a new list.
    uploading.host.attachments.value[0]!.status = `done`;
    await nextTick();
    expect(uploading.go).toHaveBeenCalledTimes(1);

    const failing = pressed([file(`uploading`)]);
    failing.host.attachments.value[0]!.status = `failed`;
    await nextTick();
    expect(failing.held.standing.value).toBe(false);
    expect(failing.go).not.toHaveBeenCalled();
});

it(`keeps only the newest press`, async () => {
    const { held, go } = pressed();
    const next = jest.fn();
    held.hold(next);
    sandboxIs(`online`);
    await nextTick();
    expect(go).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
});

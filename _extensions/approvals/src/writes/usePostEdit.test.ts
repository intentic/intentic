import type { PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { type IntenticApi, resetSandboxScope } from "@intentic/extension-api";
import { fakeSessionApi } from "@intentic/extension-api/session-testing";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { runAllTimersAsync } from "@intentic/testing/bun";
import { effectScope } from "vue";
import { bindHost } from "../host";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { leavePost, usePostEdit } from "./usePostEdit";

// Save-as-you-type; the debounce is faked. What matters: nothing leaves without the last keystroke, reading a post never
// writes it, and the words are the window's, not the page's: a page gone within the debounce sends them at once, and a
// refusal nobody was there to see is a receipt that keeps them for the next page.

await registerExtensionMessages(extensionIdOf(manifest), messages);

// A reply (URL target): no published headline, so `title` is the agent's note and the editor draws one box, not two.
const post = (overrides: Partial<PostApprovalSummary> = {}): PostApprovalSummary => ({
    id: `d`,
    kind: `post`,
    platform: `reddit`,
    target: `https://www.reddit.com/r/mcp/comments/1abc23/slug/`,
    content: `as written`,
    status: `proposed`,
    ...overrides,
});

type Approvals = IntenticApi[`sandbox`][`rpc`][`approvals`];
type Upsert = Parameters<Approvals[`upsert`]>[0];
// What one write said, read as the post it rewrote.
interface Written {
    readonly id: string;
    readonly content?: string | undefined;
    readonly title?: string | undefined;
}

// The daemon's upsert, answering as `answer` says, and the host's session primitives as the fake keeps them.
let written: Written[];
let answer: () => Promise<void>;
let session: ReturnType<typeof fakeSessionApi>;
const upsert = jest.fn((approval: Upsert) => {
    written.push(approval.kind === `post` ? { id: approval.id, content: approval.content, title: approval.title } : { id: approval.id });
    return answer().then(() => ({ ok: true as const }));
});

// One queue page, as it sets up; `close` is it going, its open editor first.
const openQueue = () => {
    const scope = effectScope();
    const edit = scope.run(() => usePostEdit())!;
    return {
        edit,
        close: (id = `d`): void => {
            leavePost(id);
            scope.stop();
        },
    };
};

beforeEach(() => {
    jest.useFakeTimers();
    resetSandboxScope();
    written = [];
    answer = () => Promise.resolve();
    upsert.mockClear();
    session = fakeSessionApi();
    bindHost(
        unstubbed<IntenticApi>(`host`, {
            ...session.api,
            sandbox: unstubbed<IntenticApi[`sandbox`]>(`sandbox`, {
                rpc: unstubbed<IntenticApi[`sandbox`][`rpc`]>(`rpc`, { approvals: unstubbed<Approvals>(`approvals`, { upsert }) }),
            }),
        }),
    );
});
afterEach(() => jest.useRealTimers());

const contentOf = (at: number): string | undefined => written[at]?.content;

// Lets a write already sent answer: nothing waits on a timer for it, so there is no timer to run.
const answered = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) {
        await Promise.resolve();
    }
};

describe("usePostEdit", () => {
    it("writes after the typing stops, not on every keystroke", async () => {
        const { edit, close } = openQueue();
        await edit.open(post());
        edit.content.value = `re`;
        edit.touch();
        edit.content.value = `rewritten`;
        edit.touch();
        expect(upsert).not.toHaveBeenCalled();
        await runAllTimersAsync();
        // One write, the last value typed, not the first.
        expect(written).toHaveLength(1);
        expect(contentOf(0)).toBe(`rewritten`);
        close();
    });

    // The gap between the last keystroke and the debounce is exactly where Approve lives.
    it("flushes on demand, so an approve cannot publish the word you just fixed", async () => {
        const { edit, close } = openQueue();
        await edit.open(post());
        edit.content.value = `fixed`;
        edit.touch();
        expect(await edit.flush()).toBe(true);
        expect(contentOf(0)).toBe(`fixed`);
        close();
    });

    it("writes the last words on the way out, and on the way into another post", async () => {
        const { edit, close } = openQueue();
        await edit.open(post());
        edit.content.value = `closing`;
        edit.touch();
        await edit.close();
        expect(written).toHaveLength(1);

        await edit.open(post({ id: `two` }));
        edit.content.value = `switching`;
        edit.touch();
        await edit.open(post({ id: `three` }));
        expect(written).toHaveLength(2);
        expect(written[1]?.id).toBe(`two`);
        close(`three`);
    });

    // Leaving one post's words for another's fires the first one's close and the second one's open together; the close's
    // write landing last must not shut the post just opened.
    it("keeps the next post open when the last one's close lands after it", async () => {
        const landing = Promise.withResolvers<void>();
        answer = () => landing.promise;
        const { edit, close } = openQueue();
        await edit.open(post());
        edit.content.value = `left behind`;
        const closing = edit.close();
        const opening = edit.open(post({ id: `next` }));
        landing.resolve();
        await closing;
        await opening;
        expect(edit.isEditing(post({ id: `next` }))).toBe(true);
        expect(contentOf(0)).toBe(`left behind`);
        close(`next`);
    });

    // Opening a post to read it must not dirty the file, or a short debounce would flash the queue under someone who
    // only looked.
    it("never writes when nothing changed", async () => {
        const { edit, close } = openQueue();
        await edit.open(post());
        edit.touch();
        await runAllTimersAsync();
        await edit.close();
        expect(upsert).not.toHaveBeenCalled();
        close();
    });

    it("does not re-send a change it already wrote", async () => {
        const { edit, close } = openQueue();
        await edit.open(post());
        edit.content.value = `once`;
        await edit.flush();
        await edit.flush();
        await edit.close();
        expect(written).toHaveLength(1);
        close();
    });

    // The footer's count reads the live field, not the last save, since it decides whether the post can go out at all.
    it("counts the words being typed, not the ones on disk", async () => {
        const { edit, close } = openQueue();
        const target = post();
        expect(edit.liveLength(target)).toBe(`as written`.length);
        await edit.open(target);
        edit.content.value = `much longer than before`;
        expect(edit.liveLength(target)).toBe(`much longer than before`.length);
        // A different row still reports its own.
        expect(edit.liveLength(post({ id: `other`, content: `x` }))).toBe(1);
        close();
    });

    it("leaves a note the platform does not publish alone", async () => {
        // On a reply, `title` is the agent's own note (postText.ts), not a headline.
        const { edit, close } = openQueue();
        await edit.open(post({ title: `why this reply` }));
        edit.content.value = `rewritten`;
        await edit.flush();
        expect(written[0]?.title).toBe(`why this reply`);
        close();
    });

    it("carries a published headline, and never blanks one", async () => {
        // A titled, non-reply post: the shape where the editor draws a second box.
        const article = post({ target: `r/webdev`, title: `Ship it on Friday` });
        const { edit, close } = openQueue();
        await edit.open(article);
        edit.title.value = `Ship it on Monday`;
        await edit.flush();
        expect(written[0]?.title).toBe(`Ship it on Monday`);

        // Selecting the headline to retype it empties the field for a moment; saving that would leave a post that can't
        // go out, so an emptied headline means unchanged.
        edit.title.value = ``;
        edit.content.value = `body moved on`;
        await edit.flush();
        expect(written[1]).toMatchObject({ content: `body moved on`, title: `Ship it on Monday` });
        close();
    });

    // An action row has no pencil, but the page still asks if it's the one open; the answer is always no.
    it("is never editing an action", async () => {
        const { edit, close } = openQueue();
        await edit.open(post());
        expect(edit.isEditing({ id: `d`, kind: `action`, summary: `s`, instructions: `i`, status: `proposed` })).toBe(true);
        expect(edit.isEditing({ id: `other`, kind: `action`, summary: `s`, instructions: `i`, status: `proposed` })).toBe(false);
        close();
    });
});

describe("the words outlive the page", () => {
    // The page going within the debounce: its editor's unmount used to restart the timer, so the write went out after the
    // page was gone, through a mutation it had disposed.
    it("sends the last words at once when the editor goes, not a debounce later", async () => {
        const { edit, close } = openQueue();
        await edit.open(post());
        edit.content.value = `typed, then off to the chat`;
        edit.touch();
        close();
        await answered();
        expect(written.map((one) => one.content)).toEqual([`typed, then off to the chat`]);
        await runAllTimersAsync();
        expect(written).toHaveLength(1);
    });

    it("says a refusal nobody saw as a receipt, and the page opened again is on the words with the reason", async () => {
        answer = () => Promise.reject(new Error(`The sandbox is offline.`));
        const first = openQueue();
        await first.edit.open(post());
        first.edit.content.value = `the reader's words`;
        first.edit.touch();
        first.close();
        await answered();
        expect(session.receipts).toEqual([{ tone: `problem`, title: `Could not save your changes.`, detail: `The sandbox is offline.` }]);

        const again = openQueue();
        expect(again.edit.isEditing(post())).toBe(true);
        expect(again.edit.content.value).toBe(`the reader's words`);
        expect(again.edit.refusal.value).toEqual({ tone: `danger`, title: `Could not save your changes.`, detail: `The sandbox is offline.` });

        // Approving now would publish the old words: the flush says they are not on disk, and the press stops there.
        expect(await again.edit.flush()).toBe(false);
        answer = () => Promise.resolve();
        expect(await again.edit.flush()).toBe(true);
        expect(again.edit.refusal.value).toBeUndefined();
        expect(written.at(-1)?.content).toBe(`the reader's words`);
        // Said once: the open page said the second refusal itself.
        expect(session.receipts).toHaveLength(1);
        again.close();
    });

    it("sends what waits when the page itself is closed", async () => {
        const { edit, close } = openQueue();
        await edit.open(post());
        edit.content.value = `then the tab closed`;
        edit.touch();
        await session.pagehide();
        expect(written.map((one) => one.content)).toEqual([`then the tab closed`]);
        close();
    });
});

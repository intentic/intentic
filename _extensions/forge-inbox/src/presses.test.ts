import { type IntenticApi, resetSandboxScope } from "@intentic/extension-api";
import { fakeSessionApi } from "@intentic/extension-api/session-testing";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { effectScope } from "vue";
import { bindHost } from "./host";
import { messages } from "./i18n";
import { anIssue, aPull } from "./item.testing";
import { manifest } from "./manifest";
import { pressingItem, pressNotices, pressWrite, watchPresses } from "./presses";

// Merge pressed, confirmed, and the reader leaves the inbox (or cancels the dialog) while GitHub thinks about it. These
// hold that the write and its answer are the window's, not the view's: a refusal that lands with no inbox open is said
// as a receipt and waits on the next inbox, a row opened meanwhile holds its press, and a second press sends nothing.

await registerExtensionMessages(extensionIdOf(manifest), messages);

// The backend's press routes: each POST waits for the test to answer it.
const fakeBackend = () => {
    const session = fakeSessionApi();
    const posts: { path: string; body: unknown; go: () => void; refuse: (error: Error) => void }[] = [];
    const json = <T>(path: string, init?: RequestInit): Promise<T> => {
        const answer = Promise.withResolvers<T>();
        // The backend's own `{ ok: true }`, parsed as the host parses every answer.
        posts.push({ path, body: JSON.parse(String(init?.body ?? `{}`)), go: () => answer.resolve(JSON.parse(`{ "ok": true }`)), refuse: answer.reject });
        return answer.promise;
    };
    bindHost(unstubbed<IntenticApi>(`host`, { ...session.api, backend: unstubbed<IntenticApi[`backend`]>(`backend`, { json }) }));
    return { session, posts };
};

// One inbox, as it sets up; `close` is it going.
const openInbox = () => {
    const scope = effectScope();
    scope.run(() => watchPresses());
    return { close: (): void => scope.stop() };
};

const settle = jest.fn(() => Promise.resolve());
const pull = aPull({ number: 12 });

beforeEach(() => {
    resetSandboxScope();
    settle.mockClear();
});

test(`a merge refused after the inbox closed is a receipt, and the inbox opened again says it once`, async () => {
    const backend = fakeBackend();
    const inbox = openInbox();
    const merging = pressWrite(pull, `merge`, ``, settle);
    expect(pressingItem()).toBe(pull.id);
    inbox.close();

    backend.posts[0]?.refuse(new Error(`Head branch was modified. Review and try the merge again.`));
    await merging;

    // Held to the head the reader saw, and re-read whether it went or not.
    expect(backend.posts.map((one) => [one.path, one.body])).toEqual([[`/items/${encodeURIComponent(pull.id)}/merge`, { sha: pull.pull?.headSha }]]);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(backend.session.receipts).toEqual([
        { tone: `problem`, title: `Couldn't merge #12.`, detail: `Head branch was modified. Review and try the merge again.` },
    ]);

    const reopened = openInbox();
    expect(pressNotices()).toEqual([
        { tone: `danger`, title: `Couldn't merge #12.`, detail: `Head branch was modified. Review and try the merge again.`, key: `forge/${encodeURIComponent(pull.id)}/merge` },
    ]);
    expect(pressingItem()).toBeUndefined();
    reopened.close();
    const later = openInbox();
    expect(pressNotices()).toEqual([]);
    later.close();
});

test(`an inbox opened while a write runs holds the row's press, and a second press sends nothing`, async () => {
    const backend = fakeBackend();
    const issue = anIssue({ number: 72 });
    const closing = pressWrite(issue, `close`, `  Fixed in abc.  `, settle);

    const inbox = openInbox();
    expect(pressingItem()).toBe(issue.id);
    await pressWrite(issue, `close`, ``, settle);
    expect(backend.posts).toHaveLength(1);
    expect(backend.posts[0]?.body).toEqual({ body: `Fixed in abc.` });

    backend.posts[0]?.go();
    await closing;
    // Seen ending where the inbox was open: said there, not as a receipt.
    expect(backend.session.receipts).toEqual([]);
    expect(pressNotices()).toEqual([{ tone: `success`, title: `Closed #72.`, key: `forge/${encodeURIComponent(issue.id)}/close` }]);
    inbox.close();
});

test(`a write that goes with no inbox open says so in a receipt`, async () => {
    const backend = fakeBackend();
    const commenting = pressWrite(pull, `comment`, `Looks good.`, settle);
    backend.posts[0]?.go();
    await commenting;
    expect(backend.session.receipts).toEqual([{ tone: `done`, title: `Commented on #12.` }]);
});

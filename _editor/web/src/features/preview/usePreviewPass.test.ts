// A Browsers tab's answer to its frame asking for a guarded preview's pass: the daemon's one-time link goes into the
// frame, and an ask back within moments is explained, not answered again, with a tab of its own as the way on.
import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { nextTick } from "vue";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { mounting } from "../../testing/mounting";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

const PREVIEW = `https://preview-shop-0123456789ab.example.test`;
const LINK = `${PREVIEW}/__intentic/preview-pass?ticket=t1&to=%2Fcart`;

const previewPass = jest.fn(async (input: { url: string }) => ({ url: `${PREVIEW}/__intentic/preview-pass?ticket=t1&to=${encodeURIComponent(new URL(input.url).pathname)}` }));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: fakeSandboxRpc({ ports: { previewPass: (input: { url: string }) => previewPass(input) } }),
}));

const { usePreviewPass } = await import("./usePreviewPass");

// Any message source stands for the tab's own frame; a port is one.
const frame = new MessageChannel().port1;

// What the code under test touches on the tab it opens.
interface OpenedTab {
    opener: unknown;
    location: { href: string };
    close: () => void;
}

const mount = mounting();
const tab = (): ReturnType<typeof usePreviewPass> => {
    let pass: ReturnType<typeof usePreviewPass> | undefined;
    mount({ setup: () => { pass = usePreviewPass(() => frame, () => PREVIEW); return () => null; } });
    return pass!;
};

const ask = async (href: string): Promise<void> => {
    window.dispatchEvent(new MessageEvent(`message`, { data: { intentic: `preview-pass`, href }, source: frame }));
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

afterEach(() => {
    unstubAllGlobals();
    previewPass.mockClear();
});

it(`answers the frame's ask with the daemon's one-time link, for the address the frame was on`, async () => {
    const { link, notice } = tab();
    await ask(`${PREVIEW}/cart`);

    expect(previewPass).toHaveBeenCalledWith({ url: `${PREVIEW}/cart` });
    expect(link.value).toBe(LINK);
    expect(notice.value).toBeUndefined();
});

// The browser did not keep the pass (cookies blocked for the preview, or in frames): another would only come back too.
it(`explains an ask back moments after a pass instead of minting another, and offers the preview a tab of its own`, async () => {
    const { notice } = tab();
    await ask(`${PREVIEW}/cart`);
    await ask(`${PREVIEW}/cart`);

    expect(previewPass).toHaveBeenCalledTimes(1);

    // The tab is opened on the press, before the daemon answers, then cut from this window and sent through a pass of its own.
    const opened: OpenedTab = { opener: window, location: { href: `` }, close: () => undefined };
    // SAFETY: the code under test touches only `opener`, `location.href` and `close` on the window it opens.
    const open = jest.fn((): Window | null => opened as Window);
    stubGlobal(`open`, open);
    notice.value?.action?.run();
    expect(open).toHaveBeenCalledWith(``, `_blank`);
    await waitFor(() => expect(opened.location.href).toBe(LINK));
    expect(opened.opener).toBeNull();
    expect(previewPass).toHaveBeenCalledTimes(2);
});

it.each<[string, () => Promise<{ url: string }>]>([
    [`a refusal`, () => Promise.reject(new SandboxHttpError(403, `Guests can't open this sandbox's previews.`))],
    [`an answer that leads off the preview's origin`, () => Promise.resolve({ url: `https://evil.test/` })],
])(`loads nothing for %s, and says so`, async (_what, answer) => {
    previewPass.mockImplementationOnce(answer);
    const { link, notice } = tab();
    await ask(`${PREVIEW}/cart`);
    expect(link.value).toBeUndefined();
    expect(notice.value?.title).toBe(`Couldn't sign you in to this preview.`);
});

// A reload or a navigation while the daemon is asked: the answer is about a page the frame has left.
it(`drops an answer that arrives after the frame moved on, and a spent link with the move`, async () => {
    let answer: (value: { url: string }) => void = () => undefined;
    previewPass.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const { link, settle } = tab();
    await ask(`${PREVIEW}/cart`);
    settle();
    answer({ url: LINK });
    await nextTick();
    expect(link.value).toBeUndefined();

    await ask(`${PREVIEW}/cart`);
    expect(link.value).toBe(LINK);
    settle();
    expect(link.value).toBeUndefined();
});

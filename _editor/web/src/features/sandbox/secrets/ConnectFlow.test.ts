// What the sign-in panel shows at each point of a handshake, asserted off the handshake's own `flow` field rather
// than the provider's name. Covers three regressions: a paste field left under a self-finishing flow, a redirect
// grant not recognized off the clipboard, and a panel still asking for an address while redeeming the one it has.
import "@intentic/testing/dom";
import { defineComponent, h, nextTick, ref } from "vue";
import { ui as recipes } from "@intentic/ui/recipes";
import StatusBadge from "../../../../../ui/src/components/feedback/StatusBadge.vue";
import { installI18n } from "@intentic/ui/i18n";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

interface Flow {
    provider: string;
    url: string;
    code: string;
    state?: string;
    flow?: `device` | `redirect` | `paste`;
    handshake?: string;
    redeemed?: boolean;
    landed?: boolean;
    catchers?: { kind: `device` | `browser`; label: string }[];
}

const nativeConnectFlow = ref<Flow | undefined>(undefined);
const translatorConnectFlow = ref<Flow | undefined>(undefined);
const connectSent = ref(false);
const completeConnect = jest.fn(async () => true);
const completeTranslator = jest.fn(async () => true);

// The chat store is a module singleton the panel reads directly; this is the whole of what it needs from it.
jest.doMock(`../../../models/conversations/run/useChat`, () => ({
    useChat: () => ({
        nativeConnectFlow,
        translatorConnectFlow,
        connectSent,
        connectCodeCopied: ref(false),
        accountBusy: ref(undefined),
        connectLabel: ref(``),
        completeConnect,
        completeTranslator,
    }),
}));
// Stubbed, not imported, so assertions test the panel's own markup, not <Button>'s current rendering.
jest.doMock(`@intentic/ui`, () => ({
    // The real recipes: plain class builders, and a stand-in drifts every time the kit grows a variant.
    ui: recipes,
    // `as`/`href` honoured since the panel's first control is a link to the provider, and its target is asserted here.
    Button: defineComponent({
        props: { label: String, disabled: Boolean, loading: Boolean, as: String, href: String },
        emits: [`click`],
        setup:
            (props, { emit, slots }) =>
            () =>
                h(props.as === `a` ? `a` : `button`, { disabled: props.disabled, href: props.href, onClick: () => emit(`click`) }, [
                    props.label,
                    slots["default"]?.(),
                ]),
    }),
    CopyButton: defineComponent({ render: () => h(`button`) }),
    SectionHeader: defineComponent({ props: { label: String }, setup: (props) => () => h(`span`, props.label) }),
    // The kit's own tag: the signs the provider's pages will show are drawn with it.
    StatusBadge,
}));
jest.doMock(`../../../parts/providers/ProviderLogo.vue`, () => ({ default: defineComponent({ render: () => h(`svg`) }) }));

afterEach(() => {
    nativeConnectFlow.value = undefined;
    translatorConnectFlow.value = undefined;
    connectSent.value = false;
    completeConnect.mockClear();
    completeTranslator.mockClear();
});

const mount = async (flow: Flow, kind: `native` | `routed` = `native`, onElsewhere?: () => void): Promise<HTMLElement> => {
    (kind === `native` ? nativeConnectFlow : translatorConnectFlow).value = flow;
    const { default: ConnectFlow } = await import(`./ConnectFlow.vue`);
    // The step-one sentence is one message with the bold phrase slotted in (`<i18n-t>`), which the plugin registers.
    return draw(ConnectFlow, { kind, provider: flow.provider, onElsewhere }, { plugins: [installI18n] });
};

// The trip to the provider, which is what moves the panel from asking them to go to asking for the grant. A paste
// flow has no field until this has happened, so every paste test goes through here rather than reaching for one.
const goToProvider = async (): Promise<void> => {
    connectSent.value = true;
    await nextTick();
};

const paste = async (host: HTMLElement, text: string): Promise<void> => {
    await goToProvider();
    const field = host.querySelector<HTMLInputElement>(`input[name="connectCode"]`)!;
    field.value = text;
    field.dispatchEvent(new Event(`input`));
    // Awaits the watch that recognises the address, then the render it schedules.
    await nextTick();
    await nextTick();
};

it(`a minted device sign-in shows the vendor's code and asks for nothing back`, async () => {
    const host = await mount({ provider: `meta`, url: `https://meta.example/device`, code: `WDJB-MJHT`, flow: `device`, handshake: `h1` });
    expect(host.textContent).toContain(`WDJB-MJHT`);
    expect(host.querySelector(`input[name="connectCode"]`), `a device sign-in offered a field to paste into`).toBeNull();
    expect(host.querySelector(`a`)?.getAttribute(`href`)).toBe(`https://meta.example/device`);
});

// What the clipboard does with a write, for the tests below: lands it, or refuses it as a browser may.
const withClipboard = async (writeText: (text: string) => Promise<void>, run: () => Promise<void>): Promise<void> => {
    const held = Object.getOwnPropertyDescriptor(navigator, `clipboard`);
    Object.defineProperty(navigator, `clipboard`, { configurable: true, value: { writeText, readText: async () => `` } });
    try {
        await run();
    } finally {
        if (held === undefined) {
            Reflect.deleteProperty(navigator, `clipboard`);
        } else {
            Object.defineProperty(navigator, `clipboard`, held);
        }
    }
};

const codeButton = (host: HTMLElement, code: string): HTMLButtonElement =>
    [...host.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === code)!;

// A reader on Firefox pressed the code four times, rage-clicking: after Open the copied note was already up for good,
// so a press on the code changed nothing on screen, and a refused copy said nothing at all.
describe(`a press on the device code`, () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it(`says a refused copy, and leaves the code selected for the reader's own`, async () => {
        await withClipboard(
            async () => {
                throw new DOMException(`Clipboard write is not allowed.`, `NotAllowedError`);
            },
            async () => {
                const host = await mount({ provider: `codex`, url: `https://auth.openai.com/codex/device`, code: `K7QX-2MPD`, flow: `device` });

                codeButton(host, `K7QX-2MPD`).click();
                await new Promise((resolve) => setTimeout(resolve));
                await nextTick();

                expect(host.textContent).toContain(`Couldn't copy: select the code and copy it yourself.`);
                expect(host.textContent).not.toContain(`Code copied`);
                expect(host.querySelector(`[aria-live]`)?.textContent).toContain(`Couldn't copy`);
                const field = host.querySelector<HTMLInputElement>(`input[readonly]`)!;
                expect(field.value).toBe(`K7QX-2MPD`);
                expect(document.activeElement).toBe(field);
                expect([field.selectionStart, field.selectionEnd]).toEqual([0, `K7QX-2MPD`.length]);
            },
        );
    });
});

it(`a minted redirect takes the address back once the trip has been made`, async () => {
    const host = await mount({ provider: `zai`, url: `https://bigmodel.cn/login`, code: ``, state: `st-9`, flow: `redirect`, handshake: `h3` });
    await goToProvider();
    const field = host.querySelector<HTMLInputElement>(`input[name="connectCode"]`);
    expect(field?.placeholder).toContain(`address`);
});

it(`recognises BigModel's authCode= address on its own and finishes with it`, async () => {
    const host = await mount({ provider: `zai`, url: `https://bigmodel.cn/login`, code: ``, state: `st-9`, flow: `redirect`, handshake: `h3` });
    const landed = `http://127.0.0.1:8317/?authCode=abc123&state=st-9`;
    await paste(host, landed);
    // Passed whole; the daemon does the state check, not this panel.
    expect(completeConnect).toHaveBeenCalledWith(landed);
});

it(`leaves an address carrying another attempt's state sitting in the field`, async () => {
    const host = await mount({ provider: `zai`, url: `https://bigmodel.cn/login`, code: ``, state: `st-9`, flow: `redirect`, handshake: `h3` });
    await paste(host, `http://127.0.0.1:8317/?authCode=abc123&state=someone-elses`);
    expect(completeConnect).not.toHaveBeenCalled();
});

// Google's is the sign-in this was reported on: the address arrives by itself off the clipboard, so the panel
// going quiet is the only thing that tells the user their paste was taken.
const GOOGLE_FLOW = { provider: `gemini`, url: `https://accounts.google.com/o/oauth2/v2/auth`, code: ``, state: `st-g`, flow: `redirect` } as const;
const GOOGLE_ADDRESS = `http://localhost:8317/?code=4/0AX4&state=st-g`;

it(`says the address is being redeemed, and offers nothing to redo while it is`, async () => {
    let land: ((connected: boolean) => void) | undefined;
    completeTranslator.mockImplementationOnce(() => new Promise<boolean>((resolve) => (land = resolve)));
    const host = await mount({ ...GOOGLE_FLOW }, `routed`);

    await paste(host, GOOGLE_ADDRESS);

    // Named after the provider spec's own `destination`, the same word the panel's open button uses.
    expect(host.textContent).toContain(`Finishing sign-in with Google`);
    expect(host.querySelector(`input[name="connectCode"]`), `asked for an address it was already redeeming`).toBeNull();
    expect(host.querySelector(`a`), `offered another trip to the provider mid-exchange`).toBeNull();

    land!(true);
    await nextTick();
    await nextTick();
    // The panel's own teardown is the store clearing the flow; here it stays mounted, and the field comes back empty.
    expect(host.querySelector<HTMLInputElement>(`input[name="connectCode"]`)?.value).toBe(``);
});

// A native redirect's account is minted after the grant is accepted and lands through the poll, so the panel
// outlives the paste: without this it went back to asking for the address it had just taken.
it(`waits out a redeemed grant rather than asking for the address a second time`, async () => {
    const host = await mount({
        provider: `zai`,
        url: `https://bigmodel.cn/login`,
        code: ``,
        state: `st-9`,
        flow: `redirect`,
        handshake: `h4`,
        redeemed: true,
    });
    expect(host.querySelector(`input[name="connectCode"]`), `asked again for an address it had already redeemed`).toBeNull();
    expect(host.textContent).toContain(`Finishing sign-in with Z.ai`);
});

it(`keeps a refused address in the field, so the retry is a second press`, async () => {
    completeTranslator.mockImplementationOnce(async () => false);
    const host = await mount({ ...GOOGLE_FLOW }, `routed`);

    await paste(host, GOOGLE_ADDRESS);

    expect(completeTranslator).toHaveBeenCalledWith(GOOGLE_ADDRESS);
    expect(host.querySelector<HTMLInputElement>(`input[name="connectCode"]`)?.value).toBe(GOOGLE_ADDRESS);
});

// Watched on the owner's own PC, a sign-in finishes with nothing brought back: the panel sends them to the page, says
// where it will land, and keeps the paste folded behind "somewhere else" for a browser nothing watches.
const WATCHED_CLAUDE = {
    provider: `claude`,
    url: `https://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A54321%2Fcallback&state=st-c`,
    code: ``,
    state: `st-c`,
    flow: `redirect`,
    handshake: `st-c`,
    catchers: [{ kind: `device`, label: `rog` }],
} as const;

it(`a watched sign-in still takes the address back from a browser nothing watches`, async () => {
    const host = await mount({ ...WATCHED_CLAUDE, catchers: [...WATCHED_CLAUDE.catchers] });
    const elsewhere = [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`page didn't load`))!;
    elsewhere.click();
    await nextTick();
    const field = host.querySelector<HTMLInputElement>(`input[name="connectCode"]`)!;
    expect(field.placeholder).toContain(`address`);
    field.value = `http://localhost:54321/callback?code=abc&state=st-c`;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    await nextTick();
    expect(completeConnect).toHaveBeenCalledWith(`http://localhost:54321/callback?code=abc&state=st-c`);
});

it(`a watcher that went away stops the wait and asks for the address at once`, async () => {
    connectSent.value = true;
    const host = await mount({ ...WATCHED_CLAUDE, catchers: [...WATCHED_CLAUDE.catchers] });
    expect(host.textContent).toContain(`Waiting for the sign-in on rog`);
    // The attempt's status said nobody watches any more (keepWatchers): the device's link dropped.
    nativeConnectFlow.value = { ...WATCHED_CLAUDE, catchers: [] };
    await nextTick();
    expect(host.textContent).not.toContain(`Waiting for the sign-in on rog`);
    const field = host.querySelector<HTMLInputElement>(`input[name="connectCode"]`);
    expect(field, `no paste field once nobody catches the landing`).not.toBeNull();
    expect(field!.placeholder).toContain(`address`);
});

// Half a minute was how long a password and a second factor take, so readers came back from a sign-in that had worked to a
// field asking for an address, which then vanished as the account arrived (2026-12-30).
it(`a watched sign-in goes on waiting however long it takes, and only offers the paste more plainly`, async () => {
    jest.useFakeTimers();
    try {
        const host = await mount({ ...WATCHED_CLAUDE, catchers: [...WATCHED_CLAUDE.catchers] });
        host.querySelector(`a`)!.click();
        await nextTick();
        await advanceTimersByTimeAsync(5 * 60_000);
        expect(host.textContent).toContain(`Waiting for the sign-in on rog`);
        expect(host.querySelector(`input[name="connectCode"]`), `asked for an address while somebody was still watching for it`).toBeNull();
        [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`page didn't load`))!.click();
        await nextTick();
        expect(host.querySelector(`input[name="connectCode"]`)).not.toBeNull();
    } finally {
        jest.useRealTimers();
    }
});

it(`a landing the device caught is finishing, not a reason to ask for the address, even with the field already out`, async () => {
    connectSent.value = true;
    const host = await mount({ ...WATCHED_CLAUDE, catchers: [] });
    expect(host.querySelector(`input[name="connectCode"]`)).not.toBeNull();
    nativeConnectFlow.value = { ...WATCHED_CLAUDE, catchers: [], landed: true };
    await nextTick();
    expect(host.textContent).toContain(`Finishing sign-in with Anthropic`);
    expect(host.querySelector(`input[name="connectCode"]`), `asked for an address the sandbox already held`).toBeNull();
    expect(host.querySelector(`a`), `offered another trip to the provider mid-exchange`).toBeNull();
});

// Claude's page shows `code#state`, the state being the attempt the sandbox handed back as its handshake. Readers pasted it
// and left "Finish" (Polish "Zakończ", read as "quit") unpressed, so a code that is this attempt's own now connects as it
// lands; anything the panel cannot vouch for still waits for the press, which says what it does.
describe(`a pasted Claude code`, () => {
    const CLAUDE_PASTE = { provider: `claude`, url: `https://claude.ai/oauth/authorize?state=hs-7`, code: ``, flow: `paste`, handshake: `hs-7` } as const;

    it(`connects by itself when it carries this attempt's own state`, async () => {
        const host = await mount({ ...CLAUDE_PASTE });
        await paste(host, `  abc123XYZ#hs-7 `);
        expect(completeConnect).toHaveBeenCalledWith(`abc123XYZ#hs-7`);
    });

    it(`waits for the press with a bare code, another attempt's, or something that is not a code`, async () => {
        const host = await mount({ ...CLAUDE_PASTE });
        for (const text of [`abc123XYZ`, `abc123XYZ#hs-other`, `two words#hs-7`, `a#hs-7#more`, `#hs-7`]) {
            await paste(host, text);
        }
        expect(completeConnect).not.toHaveBeenCalled();
        const press = [...host.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Connect`);
        expect(press?.textContent?.trim(), `the press is named for what it does`).toBe(`Connect`);
        expect(host.textContent).not.toContain(`Finish`);
        press!.click();
        expect(completeConnect).toHaveBeenCalledWith(`#hs-7`);
    });
});

// One press from "Add account" to the provider's page (signInTab.ts): the panel opens with the trip already made, so it
// says what to bring back on the field itself and offers going again only quietly.
describe(`a sign-in whose starting press already opened the provider`, () => {
    it(`takes Claude's code off the clipboard when the reader comes back`, async () => {
        connectSent.value = true;
        await withClipboard(
            async () => undefined,
            async () => {
                Object.defineProperty(navigator.clipboard, `readText`, { configurable: true, value: async () => `zz9#hs-9` });
                await mount({ provider: `claude`, url: `https://claude.ai/oauth/authorize`, code: ``, flow: `paste`, handshake: `hs-9` });
                window.dispatchEvent(new Event(`focus`));
                await new Promise((resolve) => setTimeout(resolve));
                await nextTick();
                expect(completeConnect).toHaveBeenCalledWith(`zz9#hs-9`);
            },
        );
    });
});

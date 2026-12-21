// What the sign-in panel shows at each point of a handshake, asserted off the handshake's own `flow` field rather
// than the provider's name. Covers three regressions: a paste field left under a self-finishing flow, a redirect
// grant not recognized off the clipboard, and a panel still asking for an address while redeeming the one it has.
import "@intentic/testing/dom";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { ui as recipes } from "@intentic/ui/recipes";
import StatusBadge from "../../../../../ui/src/components/feedback/StatusBadge.vue";
import { IconStub } from "@intentic/ui/testing";
import { installI18n } from "@intentic/ui/i18n";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";

interface Flow {
    provider: string;
    url: string;
    code: string;
    state?: string;
    flow?: `device` | `redirect` | `paste`;
    handshake?: string;
    redeemed?: boolean;
    catchers?: { kind: `device` | `browser`; label: string }[];
}

const nativeConnectFlow = ref<Flow | undefined>(undefined);
const translatorConnectFlow = ref<Flow | undefined>(undefined);
const connectSent = ref(false);
const connectCodeCopied = ref(false);
const completeConnect = jest.fn(async () => true);
const completeTranslator = jest.fn(async () => true);

// The chat store is a module singleton the panel reads directly; this is the whole of what it needs from it.
jest.doMock(`../../../models/conversations/run/useChat`, () => ({
    useChat: () => ({
        nativeConnectFlow,
        translatorConnectFlow,
        connectSent,
        connectCodeCopied,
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

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    nativeConnectFlow.value = undefined;
    translatorConnectFlow.value = undefined;
    connectSent.value = false;
    connectCodeCopied.value = false;
    completeConnect.mockClear();
    completeTranslator.mockClear();
});

const mount = async (flow: Flow, kind: `native` | `routed` = `native`, onElsewhere?: () => void): Promise<HTMLElement> => {
    (kind === `native` ? nativeConnectFlow : translatorConnectFlow).value = flow;
    const { default: ConnectFlow } = await import(`./ConnectFlow.vue`);
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp(defineComponent({ render: () => h(ConnectFlow, { kind, provider: flow.provider, onElsewhere }) }));
    // Icon is registered globally by the app shell; not under test here.
    app.component(`Icon`, IconStub);
    // The step-one sentence is one message with the bold phrase slotted in (`<i18n-t>`), which the plugin registers.
    installI18n(app);
    app.mount(host);
    return host;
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

// H6a: the ChatGPT sign-in took three presses of Open and a copy by hand, since the page that opens asks for the code
// the panel was showing. The press that opens it now copies it too, and the code copies on a press of its own.
it(`a device sign-in copies its code with the press that opens the page, and says so`, async () => {
    const writes: string[] = [];
    const held = Object.getOwnPropertyDescriptor(navigator, `clipboard`);
    Object.defineProperty(navigator, `clipboard`, {
        configurable: true,
        value: { writeText: async (text: string) => void writes.push(text), readText: async () => `` },
    });
    try {
        const host = await mount({ provider: `codex`, url: `https://auth.openai.com/codex/device`, code: `K7QX-2MPD`, flow: `device`, handshake: `h9` });
        expect(host.textContent).not.toContain(`Code copied`);

        host.querySelector<HTMLAnchorElement>(`a[href="https://auth.openai.com/codex/device"]`)!.click();
        // The write and the note it raises are several awaits deep; a macrotask flush avoids counting ticks.
        await new Promise((resolve) => setTimeout(resolve));
        await nextTick();

        expect(writes).toEqual([`K7QX-2MPD`]);
        expect(host.textContent).toContain(`Code copied: paste it on the page.`);
        expect(host.textContent, `the copied note replaced the wait, which is still on`).toContain(`Waiting`);
        [...host.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `K7QX-2MPD`)!.click();
        expect(writes).toEqual([`K7QX-2MPD`, `K7QX-2MPD`]);
    } finally {
        if (held === undefined) {
            Reflect.deleteProperty(navigator, `clipboard`);
        } else {
            Object.defineProperty(navigator, `clipboard`, held);
        }
    }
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

    it(`answers every press with its own Copied, heard as well as seen`, async () => {
        await withClipboard(
            async () => undefined,
            async () => {
                const host = await mount({ provider: `codex`, url: `https://auth.openai.com/codex/device`, code: `K7QX-2MPD`, flow: `device` });
                jest.useFakeTimers();
                const live = (): string => host.querySelector(`[aria-live]`)?.textContent?.trim() ?? ``;

                // The held note goes up with the first copy and stays; what follows has to show past it.
                codeButton(host, `K7QX-2MPD`).click();
                await advanceTimersByTimeAsync(0);
                expect(host.textContent).toContain(`Code copied: paste it on the page.`);
                expect(live()).toBe(`Copied`);

                await advanceTimersByTimeAsync(1_600);
                expect(live(), `the acknowledgement outstayed its moment`).toBe(``);

                codeButton(host, `K7QX-2MPD`).click();
                await advanceTimersByTimeAsync(0);
                expect(live(), `a second press changed nothing`).toBe(`Copied`);
                expect(host.querySelector(`button[aria-label="Copy the code"]`)?.textContent).toContain(`Copied`);
            },
        );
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

it(`a minted device sign-in with no code waits rather than showing an empty code box`, async () => {
    const host = await mount({ provider: `zai`, url: `https://z.ai/oauth`, code: ``, flow: `device`, handshake: `h2` });
    expect(host.textContent).toContain(`Waiting for approval`);
    expect(host.querySelector(`input[name="connectCode"]`)).toBeNull();
});

// The dead-end page is warned about BEFORE the trip and asked about after it: read the other way round, the
// warning arrives once the reader is two tabs away and has already met the failure.
it(`a minted redirect warns the page won't load before sending anyone to it`, async () => {
    const host = await mount({ provider: `zai`, url: `https://bigmodel.cn/login`, code: ``, state: `st-9`, flow: `redirect`, handshake: `h3` });
    expect(host.textContent).toContain(`won't load`);
    expect(host.querySelector(`input[name="connectCode"]`), `asked for an address before sending anyone to fetch one`).toBeNull();
});

it(`a minted redirect takes the address back once the trip has been made`, async () => {
    const host = await mount({ provider: `zai`, url: `https://bigmodel.cn/login`, code: ``, state: `st-9`, flow: `redirect`, handshake: `h3` });
    await goToProvider();
    const field = host.querySelector<HTMLInputElement>(`input[name="connectCode"]`);
    expect(field?.placeholder).toContain(`address`);
});

// The panel that shipped drew the dead-end page at full size next to an 11px button, wearing the emphasis ring
// the app uses for focus: in the recorded session the reader pressed the picture, which is inert, and got nothing.
// Both halves are asserted, since either alone brings the decoy back.
it(`keeps the dead-end page off the step where the only action is leaving`, async () => {
    const host = await mount({ ...GOOGLE_FLOW }, `routed`);
    expect(host.textContent, `drew the page to copy from before there was anything to copy`).not.toContain(`This site can't be reached`);
    // Exactly one place to press: going. A second control here is what the picture used to be mistaken for.
    expect(host.querySelectorAll(`a`)).toHaveLength(1);
});

it(`shows the dead-end page only when asked, and never as something to press`, async () => {
    const host = await mount({ ...GOOGLE_FLOW }, `routed`);
    await goToProvider();
    expect(host.textContent).not.toContain(`This site can't be reached`);

    const disclosure = [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`What that page looks like`))!;
    disclosure.click();
    await nextTick();

    const picture = host.querySelector(`[aria-hidden="true"]`)!;
    expect(picture.textContent).toContain(`This site can't be reached`);
    expect(picture.className, `a picture that swallows presses reads as a control`).toContain(`pointer-events-none`);
});

// Someone who already made the trip — a reopened panel, a second tab — would otherwise have only Cancel.
it(`lets a reader who already holds the address reach the field without another trip`, async () => {
    const host = await mount({ ...GOOGLE_FLOW }, `routed`);
    const already = [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Already have it`))!;
    already.click();
    await nextTick();
    expect(host.querySelector(`input[name="connectCode"]`)).not.toBeNull();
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

it(`a sign-in watched on the owner's machine asks for nothing back, and says where it finishes`, async () => {
    const host = await mount({ ...WATCHED_CLAUDE, catchers: [...WATCHED_CLAUDE.catchers] });
    expect(host.textContent).toContain(`Finishes by itself on rog`);
    expect(host.querySelector(`input[name="connectCode"]`), `asked for a paste a device is already catching`).toBeNull();
    host.querySelector(`a`)!.click();
    await nextTick();
    expect(host.textContent).toContain(`Waiting for the sign-in on rog`);
    expect(host.querySelector(`input[name="connectCode"]`), `the trip alone opened the paste field`).toBeNull();
});

it(`a watched sign-in still takes the address back from a browser nothing watches`, async () => {
    const host = await mount({ ...WATCHED_CLAUDE, catchers: [...WATCHED_CLAUDE.catchers] });
    const elsewhere = [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Signing in elsewhere`))!;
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

it(`a watched sign-in still waiting half a minute after the trip brings the field forward by itself`, async () => {
    jest.useFakeTimers();
    try {
        const host = await mount({ ...WATCHED_CLAUDE, catchers: [...WATCHED_CLAUDE.catchers] });
        // Nothing counts down before the reader has gone.
        await advanceTimersByTimeAsync(60_000);
        expect(host.querySelector(`input[name="connectCode"]`)).toBeNull();
        host.querySelector(`a`)!.click();
        await nextTick();
        await advanceTimersByTimeAsync(29_000);
        expect(host.querySelector(`input[name="connectCode"]`), `the field came forward before the patience ran out`).toBeNull();
        await advanceTimersByTimeAsync(1_000);
        expect(host.querySelector(`input[name="connectCode"]`), `still only behind "Signing in elsewhere?" after 30 s`).not.toBeNull();
    } finally {
        jest.useRealTimers();
    }
});

it(`draws the dead-end page at the address the provider was really sent to`, async () => {
    const host = await mount({ ...WATCHED_CLAUDE, catchers: [...WATCHED_CLAUDE.catchers] });
    [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Signing in elsewhere`))!.click();
    await nextTick();
    [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`What that page looks like`))!.click();
    await nextTick();
    expect(host.querySelector(`[aria-hidden="true"]`)?.textContent).toContain(`localhost:54321/callback?code=4/0AX4…`);
});

// UX review 2026-10-18, F03 and F09: Google's page names a different app and warns about where it came from, Devin's
// happens on Windsurf and hands over "an authentication token for Devin CLI". Both are said before the trip.
describe(`what the provider's own pages will show`, () => {
    it(`tells a Google sign-in about Antigravity and its warning, with a way to another provider`, async () => {
        const elsewhere = jest.fn();
        const host = await mount({ ...GOOGLE_FLOW }, `routed`, elsewhere);
        expect(host.textContent).toContain(`You'll see`);
        expect(host.textContent).toContain(`Google Antigravity`);
        expect(host.textContent).toContain(`Google Play`);
        [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Use another provider instead`))!.click();
        expect(elsewhere).toHaveBeenCalledTimes(1);
    });

    it(`names Devin's pasted value a token, as its page does, everywhere the panel asks for it`, async () => {
        const host = await mount({ provider: `devin`, url: `https://app.devin.ai/auth/cli/continue?state=s1`, code: ``, handshake: `hd` });
        expect(host.textContent).toContain(`Windsurf`);
        expect(host.textContent).toContain(`the company behind Devin`);
        expect(host.textContent).toContain(`an authentication token for Devin CLI`);
        expect(host.textContent).toContain(`paste the token its last page shows`);
        expect(host.textContent, `offered a way out of a sign-in nothing warns about`).not.toContain(`Use another provider`);
        await goToProvider();
        const field = host.querySelector<HTMLInputElement>(`input[name="connectCode"]`)!;
        expect(field.placeholder).toBe(`Paste the token…`);
        expect(host.querySelector(`label`)?.textContent).toBe(`Paste the token`);
    });

    it(`says nothing extra for a sign-in whose pages match what the panel says`, async () => {
        const host = await mount({ provider: `claude`, url: `https://claude.ai/oauth/authorize`, code: ``, handshake: `hc` });
        expect(host.textContent).not.toContain(`You'll see`);
        expect(host.textContent).toContain(`paste the code it shows`);
    });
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

    it(`is not taken from a Devin token, which carries no state`, async () => {
        const host = await mount({ provider: `devin`, url: `https://app.devin.ai/auth/cli/continue`, code: ``, flow: `paste`, handshake: `hd` });
        await paste(host, `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkZXZpbiJ9.c2lnbmF0dXJl`);
        expect(completeConnect).toHaveBeenCalledTimes(0);
    });
});

// One press from "Add account" to the provider's page (signInTab.ts): the panel opens with the trip already made, so it
// says what to bring back on the field itself and offers going again only quietly.
describe(`a sign-in whose starting press already opened the provider`, () => {
    it(`opens on the field, says what to bring back, and puts the caret there`, async () => {
        connectSent.value = true;
        const host = await mount({ provider: `claude`, url: `https://claude.ai/oauth/authorize`, code: ``, flow: `paste`, handshake: `hc` });
        await nextTick();
        const field = host.querySelector<HTMLInputElement>(`input[name="connectCode"]`)!;
        expect(field).not.toBeNull();
        expect(document.activeElement).toBe(field);
        expect(host.textContent).toContain(`paste the code it shows`);
        const links = [...host.querySelectorAll(`a`)];
        expect(links.map((link) => link.textContent?.trim())).toEqual([`Open again`]);
    });

    it(`keeps a redirect's warning that the last page won't load beside the field`, async () => {
        connectSent.value = true;
        const host = await mount({ ...GOOGLE_FLOW }, `routed`);
        expect(host.querySelector(`input[name="connectCode"]`)).not.toBeNull();
        expect(host.textContent).toContain(`won't load`);
        expect(host.textContent, `the trip note is still there for a reader who meets the page first`).toContain(`Google Antigravity`);
    });

    it(`a device sign-in says the code went with the press, and offers going again only quietly`, async () => {
        connectSent.value = true;
        connectCodeCopied.value = true;
        const host = await mount({ provider: `codex`, url: `https://auth.openai.com/codex/device`, code: `K7QX-2MPD`, flow: `device`, handshake: `h9` });
        expect(host.textContent).toContain(`Code copied: paste it on the page.`);
        expect([...host.querySelectorAll(`a`)].map((link) => link.textContent?.trim())).toEqual([`Open again`]);
    });

    it(`a watched sign-in waits for the landing rather than asking to go`, async () => {
        connectSent.value = true;
        const host = await mount({ ...WATCHED_CLAUDE, catchers: [...WATCHED_CLAUDE.catchers] });
        expect(host.textContent).toContain(`Waiting for the sign-in on rog`);
        expect([...host.querySelectorAll(`a`)].map((link) => link.textContent?.trim())).toEqual([`Open again`]);
    });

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

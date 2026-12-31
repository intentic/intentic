import type { User } from "@intentic/api-contract";
import { freshImport, mocked, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { nextTick, ref } from "vue";
import type { AnalyticsChoice } from "./analyticsConsent";
import { NO_PRODUCT_WORDS, type ProductWords } from "./analyticsEvents/productWords";

// Stands in for useAuth's module singleton, one per boot so no earlier boot's watcher hears this one's sign-ins.
let user = ref<User | null>(null);
jest.doMock("posthog-js", () => ({
    posthog: {
        init: jest.fn(),
        identify: jest.fn(),
        reset: jest.fn(),
        capture: jest.fn(),
        captureException: jest.fn(),
        opt_in_capturing: jest.fn(),
        opt_out_capturing: jest.fn(),
        startSessionRecording: jest.fn(),
        stopSessionRecording: jest.fn(),
        register: jest.fn(),
        unregister: jest.fn(),
        alias: jest.fn(),
        get_property: jest.fn(),
        get_distinct_id: jest.fn(() => `anonymous`),
    },
}));

// environment.ts reads `window.env` once, at import; this is the same object under the same name, mutated per case,
// since the module under test reads the key through it on every call.
const environment = {
    production: false,
    api: { url: `` },
    auth: { googleClientId: `` },
    analytics: { posthogKey: ``, posthogHost: `https://app.intentic.dev/wire`, posthogUiHost: `https://eu.posthog.com` },
    afterSignOut: ``,
};
jest.doMock("./environments/environment", () => ({ environment }));

// What the router answers, as main.ts hands it over: the workspace route, and nothing else.
const routePatternOf = (path: string): string | undefined => (path.startsWith(`/workspace`) ? `/workspace/:path*` : undefined);

const { analyticsChoice } = await import("./analyticsConsent");
const { activeSandboxId } = await import("./storage/activeSandbox");
const { queryClient } = await import("../lib/queryPersistence");
const { rpcKey } = await import("../lib/queryKeys");
const { sandboxAnalyticsGate } = await import("../features/sandbox/analytics/analyticsGate");

const person = (id: string, over: Partial<User> = {}): User => ({ id, email: `someone@example.com`, name: `Someone`, image: null, ...over });
const signIn = async (who: User | null): Promise<void> => {
    user.value = who;
    await nextTick();
};

interface Boot {
    readonly key?: string;
    // The app's init script (windows.rs), the only signal that tells this SPA it runs in the desktop app.
    readonly desktop?: { version: string; installId: string; update: string | null; internal?: boolean };
    readonly launchId?: string;
    readonly product?: ProductWords;
    readonly choice?: AnalyticsChoice;
    readonly gate?: Parameters<typeof import("./analytics").initAnalytics>[2];
}
const DESKTOP = { version: `1.15.1`, installId: `install-abc`, update: null };

// A page load: the module fresh, `loading` its SDK still on the way.
const load = async ({ key = `phc_test`, desktop, launchId, product, choice = `allow`, gate }: Boot = {}) => {
    environment.analytics.posthogKey = key;
    stubGlobal(`window`, {
        env: environment,
        ...(desktop && { __INTENTIC_DESKTOP__: desktop }),
        ...(launchId !== undefined && { __INTENTIC_LAUNCH_ID__: launchId }),
    });
    const { posthog } = await import(`posthog-js`);
    analyticsChoice.value = choice;
    user = ref(null);
    const analytics = await freshImport<typeof import("./analytics")>("./analytics", import.meta.url);
    const loading = analytics.initAnalytics(routePatternOf, user, gate, product);
    return { posthog, analytics, loading, config: () => mocked(posthog.init).mock.calls.at(-1)![1]! };
};
const boot = async (over?: Boot) => {
    const loaded = await load(over);
    await loaded.loading;
    return loaded;
};

beforeEach(() => {
    // The posthog-js mock instance is shared across boots: drop the previous test's calls.
    jest.clearAllMocks();
    localStorage.clear();
});
afterEach(unstubAllGlobals);

it(`stays inert without a key (dev) or with an unsubstituted envsubst placeholder`, async () => {
    for (const key of [``, `$POSTHOG_KEY`]) {
        const { posthog, analytics } = await boot({ key });
        analytics.track(`message_sent`, { agent: `claude` });
        expect(posthog.init).not.toHaveBeenCalled();
        expect(posthog.capture).not.toHaveBeenCalled();
    }
});

describe(`what the privacy policy promises`, () => {
    // The ids live in session storage and end with the tab, in the desktop window as in a browser. Canvas, console,
    // request bodies and network timing follow the PostHog project's own settings unless the client says no by name.
    it.each([{}, { desktop: DESKTOP }])(`the SDK is started with the promised options, %j`, async (over) => {
        const { config } = await boot(over);
        expect(config()).toMatchObject({
            api_host: `https://app.intentic.dev/wire`,
            persistence: `sessionStorage`,
            session_recording: {
                maskAllInputs: true,
                maskTextSelector: `*`,
                blockSelector: expect.stringContaining(`.monaco-editor`),
                captureCanvas: { recordCanvas: false },
                recordBody: false,
                recordHeaders: false,
            },
            enable_recording_console_log: false,
            capture_performance: { network_timing: false, web_vitals_attribution: false },
            capture_exceptions: false,
            error_tracking: { captureExtensionExceptions: false, exception_steps: { enabled: false } },
        });
    });

    // The router's answer is the only thing between a file path and PostHog, so both places an address leaves through
    // (an event, and the page a replay records) have to be wired to it.
    it(`an address is reported as the route the router matched, in events and in the replay`, async () => {
        const { config } = await boot();
        stubGlobal(`location`, { host: `app.intentic.dev` });
        const [beforeSend] = [config().before_send].flat();
        const address = `https://app.intentic.dev/workspace/web/src/a.ts`;
        const sent = beforeSend!({ uuid: `u1`, event: `$pageview`, properties: { $current_url: address, $pathname: `/workspace/web/src/a.ts` } });
        expect(sent?.properties).toMatchObject({ $current_url: `https://app.intentic.dev/workspace/:path*`, $pathname: `/workspace/:path*` });
        const recorded = config().session_recording!.maskCapturedNetworkRequestFn!({
            name: address,
            entryType: `navigation`,
            startTime: 0,
            duration: 0,
        });
        expect(recorded?.name).toBe(`https://app.intentic.dev/workspace/:path*`);
    });

    // Nothing the page sends names the app's install or its launch, and nothing folds it into the account, so PostHog can
    // never join a device's install, launch and crash history to a signed-in person.
    it(`the person is the account id alone, never their email or name, nor the desktop app's install or launch`, async () => {
        const { posthog } = await boot({ desktop: DESKTOP, launchId: `launch-7` });
        await signIn(person(`u2`));
        expect(posthog.alias).not.toHaveBeenCalled();
        expect(mocked(posthog.identify).mock.calls.at(-1)).toEqual([`u2`, { internal_account: false }]);
        const said = JSON.stringify([mocked(posthog.identify).mock.calls, mocked(posthog.register).mock.calls]);
        expect([`someone@example.com`, `Someone`, `install`, `launch`].filter((word) => said.includes(word))).toEqual([]);
    });
});

// Another account signed in on this browser before (client/auth/deviceAccounts.ts): the person who switched in starts
// afresh, rather than carrying on as the one identified last.
it(`starts afresh for an account other than the one this browser was identified as`, async () => {
    const { posthog } = await boot();
    mocked(posthog.get_property).mockReturnValueOnce(`identified`);
    mocked(posthog.get_distinct_id).mockReturnValueOnce(`u-work`);
    await signIn(person(`u-personal`));
    expect(posthog.reset).toHaveBeenCalledTimes(1);
    expect(mocked(posthog.identify).mock.calls.at(-1)?.[0]).toBe(`u-personal`);
});

// `reset()` empties the store super properties live in, so without re-registering, every event after a sign-out would
// lose its client tag.
it(`says which client it is, and again after a sign-out has cleared it`, async () => {
    const { posthog } = await boot({ desktop: DESKTOP });
    await signIn(person(`u1`));
    mocked(posthog.register).mockClear();
    await signIn(null);
    expect(posthog.reset).toHaveBeenCalledTimes(1);
    expect(mocked(posthog.register).mock.calls.at(-1)).toEqual([{ client: `desktop`, desktop_version: `1.15.1` }]);
});

// A reload the app forced must not read as the reader's own: the first pageview of a load names why it happened, from
// the note the reloading code left (or the navigation type).
it.each([
    [`none`, undefined, `navigate`],
    [`a reload just asked for`, (now: number) => `stale-chunk|${now}`, `stale-chunk`],
    [`a reload that never came`, (now: number) => `update|${now - 120_000}`, `navigate`],
])(`the load's first pageview says why it loaded, the note left being %s`, async (_note, note, reason) => {
    const items = new Map(note === undefined ? [] : [[`intentic.reloadReason`, note(Date.now())]]);
    stubGlobal(`sessionStorage`, {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: () => undefined,
        removeItem: (key: string) => items.delete(key),
    });
    const send = [(await boot()).config().before_send].flat()[0]!;
    const pageview = () => send({ uuid: `u`, event: `$pageview`, properties: {} })?.properties;
    expect(pageview()).toMatchObject({ load_reason: reason });
    expect(pageview()).not.toHaveProperty(`load_reason`);
    expect(items.size).toBe(0);
});

describe(`the team's own use, told from real users'`, () => {
    // The desktop app says so of a marked install, and a browser is marked once by an address with `?internal=1`.
    it(`marks every event of the team's own install or browser`, async () => {
        const marked = async (over?: Boot) => {
            jest.clearAllMocks();
            const { posthog } = await boot(over);
            return mocked(posthog.register).mock.calls.some(([properties]) => properties[`internal`] === true);
        };
        expect(await marked({ desktop: { ...DESKTOP, internal: true } })).toBe(true);
        expect(await marked({ desktop: { ...DESKTOP, internal: false } })).toBe(false);
        for (const [search, internal] of [
            [`?internal=1`, true],
            [``, true],
            [`?internal=0`, false],
        ] as const) {
            stubGlobal(`location`, { search });
            expect(await marked()).toBe(internal);
        }
    });

    // As the platform answers it (User.internal, api internal-accounts.ts), on any browser.
    it(`marks the events of the team's own account, and takes the mark off for the next account`, async () => {
        const { posthog } = await boot();
        await signIn(person(`u-team`, { internal: true }));
        expect(posthog.register).toHaveBeenCalledWith({ internal: true });
        expect(posthog.identify).toHaveBeenLastCalledWith(`u-team`, { internal_account: true });
        await signIn(null);
        jest.clearAllMocks();
        await signIn(person(`u-person`, { internal: false }));
        expect(posthog.register).not.toHaveBeenCalledWith({ internal: true });
        expect(posthog.unregister).toHaveBeenCalledWith(`internal`);
    });
});

// The registry's check runs before the queue: what fails it never reaches the SDK, sent or held.
it(`drops an event whose properties the registry refuses`, async () => {
    const { posthog, analytics } = await boot();
    const warn = jest.spyOn(console, `warn`).mockImplementation(() => undefined);
    // SAFETY: a call site's cast is exactly what the runtime check is for.
    analytics.track(`message_sent`, { agent: `claude`, branch: `feature/secret plans` } as never);
    expect(posthog.capture).not.toHaveBeenCalled();
    warn.mockRestore();
});

it(`holds milestones tracked before the SDK has loaded and sends them once it has`, async () => {
    const { posthog, analytics, loading } = await load();
    analytics.track(`sandbox_connected`, { resuming: false, machine: `own` });
    expect(posthog.capture).not.toHaveBeenCalled();
    await loading;
    expect(mocked(posthog.capture).mock.calls).toEqual([[`sandbox_connected`, { resuming: false, machine: `own` }]]);
});

// Recording a conversation's DOM cost a phone a third more main thread to open a chat, all of it asterisks.
it(`blocks the conversation in a touch screen's replay, and only there`, async () => {
    const blocked = async () => String((await boot()).config().session_recording!.blockSelector).includes(`.chat-turns`);
    expect(await blocked()).toBe(false);
    stubGlobal(`matchMedia`, (query: string) => ({ matches: query.includes(`pointer: coarse`) }));
    expect(await blocked()).toBe(true);
});

it(`keeps the SDK and milestones silent while switched off, and loads it once switched back on`, async () => {
    const { posthog, analytics, loading } = await load({ choice: `deny` });
    analytics.track(`voice_wake_off`, {});
    await nextTick();
    expect(posthog.init).not.toHaveBeenCalled();
    analyticsChoice.value = `allow`;
    await loading;
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.capture).not.toHaveBeenCalled();
});

it(`records nothing about a sandbox until it answered that it allows it, and resumes outside it`, async () => {
    activeSandboxId.value = `analytics-test`;
    const route = ref(`chat`);
    const { posthog, analytics } = await boot({ gate: sandboxAnalyticsGate(route) });
    const captured = () => {
        mocked(posthog.capture).mockClear();
        analytics.track(`voice_wake_on`, {});
        return mocked(posthog.capture).mock.calls.length === 1;
    };
    expect(captured()).toBe(false);
    queryClient.setQueryData(rpcKey(`settings.get`), { productAnalytics: true });
    expect(captured()).toBe(true);
    queryClient.setQueryData(rpcKey(`settings.get`), { productAnalytics: false });
    expect(captured()).toBe(false);
    route.value = `home:account`;
    await nextTick();
    expect(captured()).toBe(true);
    route.value = `chat`;
    await nextTick();
    expect(captured()).toBe(false);
    queryClient.removeQueries({ queryKey: rpcKey(`settings.get`) });
    activeSandboxId.value = undefined;
});

describe(`funnel milestones`, () => {
    // A sign-up is an account made moments ago; the same account coming back next week is a return, not a sign-up.
    it(`counts an account made moments ago as a sign-up, once per account, and an older one not at all`, async () => {
        const { posthog } = await boot();
        const fresh = person(`new-1`, { signInMethods: [`google`], createdAt: new Date().toISOString() });
        for (const who of [fresh, null, fresh, null, person(`old-1`, { createdAt: new Date(Date.now() - 86_400_000).toISOString() })]) {
            await signIn(who);
        }
        const signUps = mocked(posthog.capture).mock.calls.filter(([event]) => event === `signed_up`);
        expect(signUps).toEqual([[`signed_up`, expect.objectContaining({ method: `google` })]]);
    });

    it(`reports the first finished turn of an account once, and nothing before anyone has signed in`, async () => {
        const { posthog, analytics } = await boot();
        analytics.noteTurnCompleted(`aider`);
        await signIn(person(`u-turn`));
        analytics.noteTurnCompleted(`claude`);
        analytics.noteTurnCompleted(`codex`);
        const sent = mocked(posthog.capture).mock.calls.filter(([event]) => event === `first_turn_completed`);
        expect(sent).toEqual([[`first_turn_completed`, expect.objectContaining({ agent: `claude` })]]);
    });
});

// The product's own names, as main.ts hands them in (router/routePattern.ts `productWords`), reduced to these cases.
const product: ProductWords = {
    ...NO_PRODUCT_WORDS,
    place: (id) => id === `approvals`,
    command: (owner, command) => owner === `builtin` && command === `workspace.commandPalette`,
};

it(`reports a command a person ran in the product's words, never an owner's extension or project`, async () => {
    const { posthog, analytics } = await boot({ product });
    analytics.noteCommandRun(`builtin`, `workspace.commandPalette`, `keyboard`);
    analytics.noteCommandRun(`acme.client-portal`, `client-portal.syncInvoices`, `palette`);
    analytics.noteCommandRun(`builtin`, `project.focus.acme-invoices`, `palette`);
    expect(mocked(posthog.capture).mock.calls).toEqual([
        [`command_run`, { command: `workspace.commandPalette`, via: `keyboard` }],
        [`command_run`, { command: `extension`, via: `palette` }],
        [`command_run`, { command: `project.focus`, via: `palette` }],
    ]);
});

// Both places an attribute leaves through, a click event and the replay, are wired to the product's words.
it(`names a click's rail tile in the product's words, in events and in the replay`, async () => {
    const { config } = await boot({ product });
    const [beforeSend] = [config().before_send].flat();
    const chain = `a:attr__data-tile="acme-client-portal"nth-child="1"nth-of-type="1";nav:attr__data-area="rail"nth-child="1"nth-of-type="1"`;
    expect(beforeSend!({ uuid: `c`, event: `$autocapture`, properties: { $elements_chain: chain } })?.properties).toMatchObject({
        area: `rail`,
        tile: `extension`,
    });
    expect(config().session_recording!.maskAttributeFn!(`data-tile`, `acme-client-portal`)).toBe(`extension`);
});

describe(`an error nothing caught`, () => {
    const about = { seen_by: `window.error`, build: `b1` };
    const fault = (message = `x is not a function`): Error => Object.assign(new TypeError(message), { stack: `TypeError: ${message}\n    at https://app.intentic.dev/assets/index-1a2b3c4d.js:1:2` });
    beforeEach(() => stubGlobal(`location`, { host: `app.intentic.dev`, search: `` }));

    it(`is sent once however often it is thrown, and one thrown while the SDK loads goes with it`, async () => {
        const { posthog, analytics, loading } = await load();
        const early = fault();
        analytics.captureFault(early, `early`, about);
        expect(posthog.captureException).not.toHaveBeenCalled();
        await loading;
        expect(mocked(posthog.captureException).mock.calls).toEqual([[early, about]]);
        for (const kind of [`later`, `later`, `later`]) {
            analytics.captureFault(fault(`y is not defined`), kind, about);
        }
        expect(posthog.captureException).toHaveBeenCalledTimes(2);
    });

    it(`is not sent from a browser that said no, nor when it is not the app's own`, async () => {
        const refused = await boot({ choice: `allow` });
        analyticsChoice.value = `deny`;
        refused.analytics.captureFault(fault(), `a`, about);
        analyticsChoice.value = `allow`;
        refused.analytics.captureFault(new TypeError(`Failed to fetch`), `b`, about);
        expect(refused.posthog.captureException).not.toHaveBeenCalled();
    });
});

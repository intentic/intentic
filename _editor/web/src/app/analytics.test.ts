import type { User } from "@intentic/api-contract";
import { freshImport, mocked, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { nextTick, ref } from "vue";
import { NO_PRODUCT_WORDS, type ProductWords } from "./analyticsEvents/productWords";

// Plain ref stands in for useAuth's module singleton, handed to every boot as main.ts hands in the real one, so
// re-imported analytics modules (one evaluation per test) watch the same instance.
const user = ref<User | null>(null);
jest.doMock("posthog-js", () => ({
    posthog: { init: jest.fn(), identify: jest.fn(), reset: jest.fn(), capture: jest.fn(), opt_in_capturing: jest.fn(), opt_out_capturing: jest.fn(), startSessionRecording: jest.fn(), stopSessionRecording: jest.fn(), register: jest.fn(), unregister: jest.fn(), alias: jest.fn(), get_property: jest.fn(), get_distinct_id: jest.fn(() => `anonymous`) },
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

// `desktop` stands in for the app's init script (windows.rs), the only signal that tells this SPA it's running in
// the desktop app rather than a browser tab.
const bootAnalytics = async (
    posthogKey: string,
    desktop?: { version: string; installId: string; update: string | null; internal?: boolean },
    launchId?: string,
    product?: ProductWords,
) => {
    environment.analytics.posthogKey = posthogKey;
    const stubbed: { env: typeof environment } & Pick<Window, `__INTENTIC_DESKTOP__` | `__INTENTIC_LAUNCH_ID__`> = { env: environment };
    if (desktop !== undefined) {
        stubbed.__INTENTIC_DESKTOP__ = desktop;
    }
    if (launchId !== undefined) {
        stubbed.__INTENTIC_LAUNCH_ID__ = launchId;
    }
    stubGlobal(`window`, stubbed);
    const { posthog } = await import(`posthog-js`);
    const { analyticsChoice } = await import("./analyticsConsent");
    analyticsChoice.value = `allow`;
    const analytics = await freshImport<typeof import("./analytics")>("./analytics", import.meta.url);
    await analytics.initAnalytics(routePatternOf, user, undefined, product);
    return { posthog, analytics };
};

beforeEach(() => {
    // The posthog-js mock instance is shared across boots: drop the previous test's calls.
    jest.clearAllMocks();
    user.value = null;
});

describe(`initAnalytics`, () => {
    it(`stays inert without a key (dev) or with an unsubstituted envsubst placeholder`, async () => {
        const { posthog: empty } = await bootAnalytics(``);
        const { posthog: literal } = await bootAnalytics(`$POSTHOG_KEY`);
        expect(empty.init).not.toHaveBeenCalled();
        expect(literal.init).not.toHaveBeenCalled();
    });

    it(`identifies on session resolve and resets on sign-out`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`);
        // Proxied `api_host` keeps the page talking to its own origin; `sessionStorage` keeps one visit as one recording
        // across reloads.
        expect(posthog.init).toHaveBeenCalledWith(
            `phc_test`,
            expect.objectContaining({ api_host: `https://app.intentic.dev/wire`, persistence: `sessionStorage` }),
        );

        user.value = { id: `u1`, email: `a@b.c`, name: `A`, image: null };
        await nextTick();
        expect(posthog.identify).toHaveBeenCalledWith(`u1`, { internal_account: false });

        user.value = null;
        await nextTick();
        expect(posthog.reset).toHaveBeenCalledTimes(1);
    });

    // Another account signed in on this browser before (client/auth/deviceAccounts.ts): the person who switched in starts
    // afresh, rather than carrying on as the one identified last.
    it(`starts afresh for an account other than the one this browser was identified as`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`);
        mocked(posthog.get_property).mockReturnValue(`identified`);
        mocked(posthog.get_distinct_id).mockReturnValue(`u-work`);
        // As PostHog does: an identify makes that account the distinct id.
        mocked(posthog.identify).mockImplementation((id: string) => {
            mocked(posthog.get_distinct_id).mockReturnValue(id);
        });
        const resetsBefore = mocked(posthog.reset).mock.calls.length;

        user.value = { id: `u-personal`, email: `a@personal.example`, name: `A`, image: null };
        await nextTick();

        const resets = mocked(posthog.reset).mock.calls.length - resetsBefore;
        expect([resets, mocked(posthog.identify).mock.calls.at(-1)?.[0]]).toEqual([1, `u-personal`]);
        user.value = null;
        await nextTick();
    });

    // Canvas, console, request bodies and network timing follow the PostHog project's own settings unless the client says
    // no by name, so a recording of the workspace is one dashboard toggle away if this call ever loses them.
    it(`hands posthog the replay privacy options, whatever the project's own recording settings say`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`);
        expect(posthog.init).toHaveBeenCalledWith(
            `phc_test`,
            expect.objectContaining({
                session_recording: expect.objectContaining({
                    maskAllInputs: true,
                    maskTextSelector: `*`,
                    blockSelector: expect.stringContaining(`.monaco-editor`),
                    captureCanvas: { recordCanvas: false },
                    recordBody: false,
                    recordHeaders: false,
                }),
                enable_recording_console_log: false,
                capture_performance: { network_timing: false, web_vitals_attribution: false },
            }),
        );
    });

    // The router's answer is the only thing between a file path and PostHog, so both places an address leaves through
    // (an event, and the page a replay records) have to be wired to it.
    it(`reports an address as the route the router matched, in events and in the replay`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`);
        stubGlobal(`location`, { host: `app.intentic.dev` });
        const config = mocked(posthog.init).mock.calls[0]![1]!;

        const [beforeSend] = [config.before_send].flat();
        const sent = beforeSend!({ uuid: `u1`, event: `$pageview`, properties: { $current_url: `https://app.intentic.dev/workspace/web/src/a.ts`, $pathname: `/workspace/web/src/a.ts` } });
        expect(sent?.properties).toEqual({ $current_url: `https://app.intentic.dev/workspace/:path*`, $pathname: `/workspace/:path*`, load_reason: `navigate` });

        const recorded = config.session_recording!.maskCapturedNetworkRequestFn!({ name: `https://app.intentic.dev/workspace/web/src/a.ts`, entryType: `navigation`, startTime: 0, duration: 0 });
        expect(recorded?.name).toBe(`https://app.intentic.dev/workspace/:path*`);
    });

    // A reload the app forced must not read as the reader's own: the first pageview of a load names why it happened, from
    // the note the reloading code left (or the navigation type), and the pageviews of in-page navigation after it do not.
    describe(`load_reason`, () => {
        const pageview = { uuid: `u`, event: `$pageview`, properties: {} };
        const beforeSend = async () => [mocked((await bootAnalytics(`phc_test`)).posthog.init).mock.calls[0]![1]!.before_send].flat()[0]!;
        const fakeStorage = (note?: string) => {
            const items = new Map<string, string>(note === undefined ? [] : [[`intentic.reloadReason`, note]]);
            stubGlobal(`sessionStorage`, { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => items.set(key, value), removeItem: (key: string) => items.delete(key) });
        };

        it(`rides the load's first pageview only, and falls back to the navigation type`, async () => {
            fakeStorage();
            const send = await beforeSend();

            expect(send({ ...pageview, properties: {} })?.properties).toMatchObject({ load_reason: `navigate` });
            expect(send({ ...pageview, properties: {} })?.properties).not.toHaveProperty(`load_reason`);
            expect(send({ uuid: `c`, event: `$autocapture`, properties: {} })?.properties).not.toHaveProperty(`load_reason`);
        });

        it(`names the reload the app started, from the note it left, and clears the note`, async () => {
            fakeStorage(`stale-chunk|${Date.now()}`);
            const send = await beforeSend();

            expect(send({ ...pageview, properties: {} })?.properties).toMatchObject({ load_reason: `stale-chunk` });
            expect(sessionStorage.getItem(`intentic.reloadReason`)).toBeNull();
        });

        it(`ignores a note from a reload that never came`, async () => {
            fakeStorage(`update|${Date.now() - 120_000}`);
            const send = await beforeSend();

            expect(send({ ...pageview, properties: {} })?.properties).toMatchObject({ load_reason: `navigate` });
        });
    });

    // The privacy policy (legal.ts) says the identifier lives in session storage, ends with the tab and does not recognise
    // the reader coming back; the desktop app's workspace window is the same workspace app and keeps the same promise.
    it(`keeps the ids to session storage in a browser tab and in the desktop window alike`, async () => {
        const { posthog: browser } = await bootAnalytics(`phc_test`);
        const { posthog: app } = await bootAnalytics(`phc_test`, { version: `1.15.1`, installId: `install-abc`, update: null });

        expect(mocked(browser.init).mock.calls[0]![1]).toMatchObject({ persistence: `sessionStorage` });
        expect(mocked(app.init).mock.calls.at(-1)![1]).toMatchObject({ persistence: `sessionStorage` });
    });

    // Without a client tag, the desktop app (which loads this SPA) and a browser tab look like the same row, broken
    // down by user agent instead.
    it(`tags every event with the client, and names the app when it is running inside one`, async () => {
        const { posthog: browser } = await bootAnalytics(`phc_test`);
        expect(browser.register).toHaveBeenCalledWith({ client: `browser` });

        const { posthog: app } = await bootAnalytics(`phc_test`, { version: `1.15.1`, installId: `install-abc`, update: null });
        expect(app.register).toHaveBeenCalledWith({ client: `desktop`, desktop_version: `1.15.1` });
    });

    // The app's own events go under its random install id (the desktop app's analytics.ts and launch.rs). Nothing the
    // page sends names that install or its launch, and nothing folds it into the account, so PostHog can never join a
    // device's install, launch and crash history to a signed-in person.
    it(`never joins the desktop app's install or launch to the account that signs in inside it`, async () => {
        const { posthog: app } = await bootAnalytics(`phc_test`, { version: `1.15.1`, installId: `install-abc`, update: null }, `launch-7`);
        user.value = { id: `u2`, email: `a@b.c`, name: `A`, image: null };
        await nextTick();

        expect(app.alias).not.toHaveBeenCalled();
        expect(app.identify).toHaveBeenLastCalledWith(`u2`, { internal_account: false });
        const registered = mocked(app.register).mock.calls.flatMap(([properties]) => Object.entries(properties));
        const said = new Set(registered.map(([key, value]) => `${key}=${String(value)}`));
        expect([...said].filter((entry) => entry.includes(`install`) || entry.includes(`launch`))).toEqual([]);
        user.value = null;
        await nextTick();
    });

    // The person is the account id, and nothing that names them: their email and name stay with the platform.
    it(`identifies the account by its id alone, never its email or name`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`);
        user.value = { id: `u-plain`, email: `someone@example.com`, name: `Someone`, image: null };
        await nextTick();

        const sent = JSON.stringify(mocked(posthog.identify).mock.calls);
        expect([sent.includes(`someone@example.com`), sent.includes(`Someone`)]).toEqual([false, false]);
        user.value = null;
        await nextTick();
    });

    // `reset()` empties the store super properties live in, so without re-registering, every event after a sign-out
    // would lose its client tag, on desktop exactly the sessions this exists to count.
    it(`says which client it is again after a sign-out has cleared it`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`, { version: `1.15.1`, installId: `install-abc`, update: null });
        user.value = { id: `u1`, email: `a@b.c`, name: `A`, image: null };
        await nextTick();
        // Counted, not asserted outright: `user` is a module singleton, so every boot in this file leaves a live
        // watcher
        // that a sign-out here also triggers.
        const said = mocked(posthog.register).mock.calls.length;

        user.value = null;
        await nextTick();

        expect(mocked(posthog.register).mock.calls.length).toBeGreaterThan(said);
        expect(mocked(posthog.register).mock.calls.at(-1)).toEqual([{ client: `desktop`, desktop_version: `1.15.1` }]);
    });

    // The team's own test machines are told from real users' by this mark, whatever network they report from: the
    // desktop app says so of a marked install, and a browser is marked once by an address with `?internal=1`.
    it(`marks every event of the team's own install or browser as internal, and nobody else's`, async () => {
        const { posthog: app } = await bootAnalytics(`phc_test`, { version: `1.15.1`, installId: `install-abc`, update: null, internal: true });
        expect(app.register).toHaveBeenCalledWith({ internal: true });
        jest.clearAllMocks();
        const { posthog: unmarked } = await bootAnalytics(`phc_test`, { version: `1.15.1`, installId: `install-abc`, update: null, internal: false });
        expect(unmarked.register).not.toHaveBeenCalledWith({ internal: true });

        try {
            stubGlobal(`location`, { search: `?internal=1` });
            jest.clearAllMocks();
            const { posthog: marked } = await bootAnalytics(`phc_test`);
            expect(marked.register).toHaveBeenCalledWith({ internal: true });
            // The mark is the browser's: a later page with no parameter keeps it.
            stubGlobal(`location`, { search: `` });
            jest.clearAllMocks();
            const { posthog: later } = await bootAnalytics(`phc_test`);
            expect(later.register).toHaveBeenCalledWith({ internal: true });
        } finally {
            stubGlobal(`location`, { search: `?internal=0` });
            jest.clearAllMocks();
            const { posthog: cleared } = await bootAnalytics(`phc_test`);
            expect(cleared.register).toHaveBeenCalledWith({ client: `browser` });
            expect(cleared.register).not.toHaveBeenCalledWith({ internal: true });
            unstubAllGlobals();
        }
    });

    // The team's own ACCOUNT, as the platform answers it (User.internal, api internal-accounts.ts), on any browser: its
    // events say so while it is signed in, and stop saying so once someone else signs in on an unmarked browser.
    it(`marks the events of the team's own account as internal, and takes the mark off for the next account`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`);
        expect(posthog.register).not.toHaveBeenCalledWith({ internal: true });

        user.value = { id: `u-team`, email: `owner@intentic.test`, name: `O`, image: null, internal: true };
        await nextTick();
        expect(posthog.register).toHaveBeenCalledWith({ internal: true });
        expect(posthog.identify).toHaveBeenLastCalledWith(`u-team`, { internal_account: true });

        jest.clearAllMocks();
        user.value = null;
        await nextTick();
        user.value = { id: `u-person`, email: `person@example.com`, name: `P`, image: null, internal: false };
        await nextTick();
        expect(posthog.register).not.toHaveBeenCalledWith({ internal: true });
        expect(posthog.unregister).toHaveBeenCalledWith(`internal`);
        expect(posthog.identify).toHaveBeenLastCalledWith(`u-person`, { internal_account: false });
        user.value = null;
        await nextTick();
    });

    // A content blocker that names PostHog's own script files gets to block them: the SDK loads them under their own
    // names, with no renaming hook for a blocker rule to miss.
    it(`loads the SDK's scripts under their own names`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`);
        const config = mocked(posthog.init).mock.calls[0]![1]!;
        expect(Object.keys(config)).not.toContain(`prepare_external_dependency_script`);
    });
});

describe(`track`, () => {
    it(`captures only when analytics is enabled`, async () => {
        const { posthog: disabled, analytics: inert } = await bootAnalytics(``);
        inert.track(`message_sent`, { agent: `claude` });
        expect(disabled.capture).not.toHaveBeenCalled();

        const { posthog, analytics } = await bootAnalytics(`phc_test`);
        analytics.track(`message_sent`, { agent: `claude` });
        expect(posthog.capture).toHaveBeenCalledWith(`message_sent`, { agent: `claude` });
    });

    // The registry's check runs before the queue: what fails it never reaches the SDK, sent or held.
    it(`drops an event whose properties the registry refuses`, async () => {
        const { posthog, analytics } = await bootAnalytics(`phc_test`);
        const warn = jest.spyOn(console, `warn`).mockImplementation(() => undefined);
        // SAFETY: a call site's cast is exactly what the runtime check is for.
        analytics.track(`message_sent`, { agent: `claude`, branch: `feature/secret plans` } as never);
        expect(posthog.capture).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(`dropped "message_sent"`));
        warn.mockRestore();
    });
});

// The SDK arrives at the page's first idle moment, not with the app: a milestone tracked before it has loaded waits,
// and goes out once it has, in the order it happened.
describe(`the SDK loading after the first screen`, () => {
    it(`holds milestones tracked before it has loaded and sends them once it has`, async () => {
        environment.analytics.posthogKey = `phc_test`;
        stubGlobal(`window`, { env: environment });
        const { posthog } = await import(`posthog-js`);
        const { analyticsChoice } = await import("./analyticsConsent");
        analyticsChoice.value = `allow`;
        const analytics = await freshImport<typeof import("./analytics")>("./analytics", import.meta.url);
        const loading = analytics.initAnalytics(routePatternOf, user);
        analytics.track(`sandbox_connected`, { resuming: false, machine: `own` });
        expect(posthog.capture).not.toHaveBeenCalled();

        await loading;
        expect(mocked(posthog.capture).mock.calls).toEqual([[`sandbox_connected`, { resuming: false, machine: `own` }]]);
    });

    // A phone's replay leaves the conversation out whole: every word of it is asterisks anyway, and recording its DOM
    // cost a phone a third more main thread to open a chat. A desktop's replay keeps its masked layout.
    it(`blocks the conversation in a touch screen's replay, and only there`, async () => {
        const touch = (query: string) => ({ matches: query.includes(`pointer: coarse`) });
        environment.analytics.posthogKey = `phc_test`;
        stubGlobal(`window`, { env: environment });
        stubGlobal(`matchMedia`, touch);
        const { posthog } = await import(`posthog-js`);
        const { analyticsChoice } = await import("./analyticsConsent");
        analyticsChoice.value = `allow`;
        await (await freshImport<typeof import("./analytics")>("./analytics", import.meta.url)).initAnalytics(routePatternOf, user);
        expect(mocked(posthog.init).mock.calls.at(-1)![1]!.session_recording!.blockSelector).toContain(`.chat-turns`);

        unstubAllGlobals();
        const { posthog: desk } = await bootAnalytics(`phc_test`);
        expect(mocked(desk.init).mock.calls.at(-1)![1]!.session_recording!.blockSelector).not.toContain(`.chat-turns`);
    });
});


describe(`the Settings switch`, () => {
    it(`keeps the SDK and milestones silent while switched off, and loads it once switched back on`, async () => {
        environment.analytics.posthogKey = `phc_test`;
        stubGlobal(`window`, { env: environment });
        const { analyticsChoice } = await import(`./analyticsConsent`);
        analyticsChoice.value = `deny`;
        const { posthog } = await import(`posthog-js`);
        const analytics = await freshImport<typeof import("./analytics")>("./analytics", import.meta.url);
        const loading = analytics.initAnalytics(routePatternOf, user);
        analytics.track(`voice_wake_off`, {});
        await nextTick();
        expect(posthog.init).not.toHaveBeenCalled();
        analyticsChoice.value = `allow`;
        await loading;
        expect(posthog.init).toHaveBeenCalledTimes(1);
        expect(posthog.capture).not.toHaveBeenCalledWith(`voice_wake_off`, {});
    });

    it(`starts on when nobody has switched it off`, async () => {
        environment.analytics.posthogKey = `phc_test`;
        stubGlobal(`window`, { env: environment });
        const consent = await freshImport<typeof import("./analyticsConsent")>(`./analyticsConsent`, import.meta.url);
        expect(consent.analyticsChoice.value).toBe(`allow`);
    });
});


describe(`sandbox switch`, () => {
    it(`stops capture while settings are unknown or off and resumes outside that sandbox`, async () => {
        environment.analytics.posthogKey = `phc_test`;
        stubGlobal(`window`, { env: environment });
        const { analyticsChoice } = await import(`./analyticsConsent`);
        const { activeSandboxId } = await import(`./storage/activeSandbox`);
        const { queryClient } = await import(`../lib/queryPersistence`);
        const { rpcKey } = await import(`../lib/queryKeys`);
        analyticsChoice.value = `allow`;
        activeSandboxId.value = `analytics-test`;
        const route = ref(`chat`);
        const { posthog } = await import(`posthog-js`);
        const analytics = await freshImport<typeof import("./analytics")>("./analytics", import.meta.url);
        const { sandboxAnalyticsGate } = await import(`../features/sandbox/analytics/analyticsGate`);
        await analytics.initAnalytics(routePatternOf, user, sandboxAnalyticsGate(route));
        analytics.track(`voice_wake_on`, {});
        expect(posthog.capture).not.toHaveBeenCalled();
        queryClient.setQueryData(rpcKey(`settings.get`), { productAnalytics: false });
        analytics.track(`voice_wake_listening`, {});
        expect(posthog.capture).not.toHaveBeenCalled();
        route.value = `home:account`;
        await nextTick();
        analytics.track(`voice_wake_yielded`, {});
        expect(posthog.capture).toHaveBeenCalledWith(`voice_wake_yielded`, {});
        route.value = `chat`;
        await nextTick();
        analytics.track(`voice_wake_cancelled`, {});
        expect(posthog.capture).not.toHaveBeenCalledWith(`voice_wake_cancelled`, {});
        queryClient.removeQueries({ queryKey: rpcKey(`settings.get`) });
        activeSandboxId.value = undefined;
    });

    it(`allows a sandbox whose daemon predates the switch, and records nothing about a sandbox until it answered`, async () => {
        environment.analytics.posthogKey = `phc_test`;
        stubGlobal(`window`, { env: environment });
        const { analyticsChoice } = await import(`./analyticsConsent`);
        const { activeSandboxId } = await import(`./storage/activeSandbox`);
        const { queryClient } = await import(`../lib/queryPersistence`);
        const { rpcKey } = await import(`../lib/queryKeys`);
        analyticsChoice.value = `allow`;
        activeSandboxId.value = `older-daemon`;
        const { posthog } = await import(`posthog-js`);
        const analytics = await freshImport<typeof import("./analytics")>("./analytics", import.meta.url);
        const { sandboxAnalyticsGate } = await import(`../features/sandbox/analytics/analyticsGate`);
        await analytics.initAnalytics(routePatternOf, user, sandboxAnalyticsGate(ref(`chat`)));
        analytics.track(`voice_wake_on`, {});
        expect(posthog.capture).not.toHaveBeenCalledWith(`voice_wake_on`, {});
        queryClient.setQueryData(rpcKey(`settings.get`), { timezone: `` });
        analytics.track(`voice_wake_off`, {});
        expect(posthog.capture).toHaveBeenCalledWith(`voice_wake_off`, {});
        queryClient.removeQueries({ queryKey: rpcKey(`settings.get`) });
        activeSandboxId.value = undefined;
    });
});

describe(`funnel milestones`, () => {
    beforeEach(() => {
        globalThis.localStorage?.clear();
    });

    // A sign-up is an account made moments ago; the same account coming back next week is a return, not a sign-up.
    it(`counts an account made moments ago as a sign-up, once per account, and an older one not at all`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`);
        user.value = { id: `new-1`, email: `a@b.c`, name: `A`, image: null, signInMethods: [`google`], createdAt: new Date().toISOString() };
        await nextTick();
        expect(posthog.capture).toHaveBeenCalledWith(`signed_up`, expect.objectContaining({ method: `google` }));

        jest.clearAllMocks();
        user.value = null;
        await nextTick();
        user.value = { id: `new-1`, email: `a@b.c`, name: `A`, image: null, signInMethods: [`google`], createdAt: new Date().toISOString() };
        await nextTick();
        expect(posthog.capture).not.toHaveBeenCalledWith(`signed_up`, expect.anything());

        user.value = null;
        await nextTick();
        user.value = { id: `old-1`, email: `a@b.c`, name: `A`, image: null, createdAt: new Date(Date.now() - 86_400_000).toISOString() };
        await nextTick();
        expect(posthog.capture).not.toHaveBeenCalledWith(`signed_up`, expect.anything());
    });

    it(`reports the first finished turn of an account once, and nothing before anyone has signed in`, async () => {
        const { posthog, analytics } = await bootAnalytics(`phc_test`);
        analytics.noteTurnCompleted(`claude`);
        expect(posthog.capture).not.toHaveBeenCalledWith(`first_turn_completed`, expect.anything());

        user.value = { id: `u-turn`, email: `a@b.c`, name: `A`, image: null };
        await nextTick();
        analytics.noteTurnCompleted(`claude`);
        analytics.noteTurnCompleted(`codex`);
        const sent = mocked(posthog.capture).mock.calls.filter(([event]) => event === `first_turn_completed`);
        expect(sent).toHaveLength(1);
        expect(sent[0]![1]).toEqual(expect.objectContaining({ agent: `claude` }));
    });
});

// The product's own names, as main.ts hands them in (router/routePattern.ts `productWords`), reduced to these cases.
const product: ProductWords = {
    ...NO_PRODUCT_WORDS,
    place: (id) => id === `approvals`,
    command: (owner, command) => owner === `builtin` && command === `workspace.commandPalette`,
};

describe(`where and what`, () => {
    it(`reports a command a person ran in the product's words, never an owner's extension or project`, async () => {
        const { posthog, analytics } = await bootAnalytics(`phc_test`, undefined, undefined, product);
        analytics.noteCommandRun(`builtin`, `workspace.commandPalette`, `keyboard`);
        analytics.noteCommandRun(`acme.client-portal`, `client-portal.syncInvoices`, `palette`);
        analytics.noteCommandRun(`builtin`, `project.focus.acme-invoices`, `palette`);
        analytics.noteCommandRun(`builtin`, `side.closeTab`, `menu`);
        expect(mocked(posthog.capture).mock.calls).toEqual([
            [`command_run`, { command: `workspace.commandPalette`, via: `keyboard` }],
            [`command_run`, { command: `extension`, via: `palette` }],
            [`command_run`, { command: `project.focus`, via: `palette` }],
            [`command_run`, { command: `builtin`, via: `menu` }],
        ]);
        expect(JSON.stringify(mocked(posthog.capture).mock.calls)).not.toContain(`acme`);
    });

    it(`sends no command run with analytics off`, async () => {
        const { posthog, analytics } = await bootAnalytics(``, undefined, undefined, product);
        analytics.noteCommandRun(`builtin`, `workspace.commandPalette`, `keyboard`);
        expect(posthog.capture).not.toHaveBeenCalled();
    });

    // Both places an attribute leaves through, a click event and the replay, are wired to the product's words.
    it(`names a click's region and rail tile in the product's words, in events and in the replay`, async () => {
        const { posthog } = await bootAnalytics(`phc_test`, undefined, undefined, product);
        const config = mocked(posthog.init).mock.calls[0]![1]!;
        const [beforeSend] = [config.before_send].flat();
        const click = (tile: string) => ({
            uuid: `c`,
            event: `$autocapture`,
            properties: { $elements_chain: `a:attr__data-tile="${tile}"nth-child="1"nth-of-type="1";nav:attr__data-area="rail"nth-child="1"nth-of-type="1"` },
        });
        expect(beforeSend!(click(`approvals`))?.properties).toMatchObject({ area: `rail`, tile: `approvals` });
        expect(beforeSend!(click(`acme-client-portal`))?.properties).toMatchObject({ area: `rail`, tile: `extension` });
        expect(config.session_recording!.maskAttributeFn!(`data-tile`, `acme-client-portal`)).toBe(`extension`);
        expect(config.session_recording!.maskAttributeFn!(`data-tile`, `approvals`)).toBe(`approvals`);
    });
});

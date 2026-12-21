import { type FakeBrowser, installBrowser, moves } from "../browser-testing.js";
import { dismissNudge, followNudge, type NudgeFacts, nudgeReason, PASSWORDS_PAGE, retryNudgePage } from "./nudge.js";
import { store } from "../store.js";

// The once-only ask to turn saving on: when it holds, that its page opens once and never again for the same state,
// and that the badge carries it until saving works, the person turns it off, or says not now.

let browser: FakeBrowser;

const facts = (over: Partial<NudgeFacts> = {}): NudgeFacts => ({ capturing: false, turnedOff: false, nativeGranted: false, paired: true, remember: undefined, ...over });

const pagesOpened = (): number => moves(browser).filter(([api, properties]) => api === "tabs.create" && JSON.stringify(properties).includes(PASSWORDS_PAGE)).length;
const badge = (): string | undefined => browser.calls.findLast(([api]) => api === "badge")?.[1]?.toString();

beforeEach(() => {
    browser = installBrowser();
});

test("why to ask: Passwords wants browsers, or this browser cannot ask it while a sandbox is paired", () => {
    expect(nudgeReason(facts())).toBe("no-native");
    expect(nudgeReason(facts({ paired: false }))).toBeUndefined();
    expect(nudgeReason(facts({ nativeGranted: true, remember: true }))).toBe("wanted");
    expect(nudgeReason(facts({ nativeGranted: true, remember: false }))).toBeUndefined();
    // Passwords did not answer (not running, no desktop app): nothing to go on.
    expect(nudgeReason(facts({ nativeGranted: true, remember: undefined }))).toBeUndefined();
    expect(nudgeReason(facts({ capturing: true }))).toBeUndefined();
    expect(nudgeReason(facts({ turnedOff: true, nativeGranted: true, remember: true }))).toBeUndefined();
});

test("the page opens once for a state, however often the browser starts", async () => {
    await followNudge(facts());
    await followNudge(facts());
    await followNudge(facts({ nativeGranted: true, remember: true }));
    expect(pagesOpened()).toBe(1);
    expect(badge()).toBe("!");
    expect(await store.passwordsNudge()).toMatchObject({ reason: "wanted", shown: true, active: true });
});

test("Passwords not answering for a while never brings the page back", async () => {
    await followNudge(facts({ nativeGranted: true, remember: true }));
    await followNudge(facts({ nativeGranted: true, remember: undefined }));
    expect(badge()).toBe("");
    await followNudge(facts({ nativeGranted: true, remember: true }));
    expect(pagesOpened()).toBe(1);
    expect(badge()).toBe("!");
});

test("once saving worked, its stopping is a new state, asked about once more", async () => {
    await followNudge(facts());
    await followNudge(facts({ capturing: true, nativeGranted: true, remember: true }));
    expect(await store.passwordsNudge()).toBeUndefined();
    expect(badge()).toBe("");
    await followNudge(facts({ nativeGranted: true, remember: true }));
    expect(pagesOpened()).toBe(2);
});

test("turned off by the person: no page and no badge", async () => {
    await followNudge(facts({ turnedOff: true }));
    expect(pagesOpened()).toBe(0);
    expect(badge()).toBe("");
});

test("Not now takes the badge away, and the page stays shut", async () => {
    await followNudge(facts());
    await dismissNudge();
    expect(badge()).toBe("");
    await followNudge(facts());
    expect(pagesOpened()).toBe(1);
    expect(badge()).toBe("");
});

test("with no window open yet the page waits, and opens once one is", async () => {
    browser.windows.length = 0;
    await followNudge(facts());
    expect(pagesOpened()).toBe(0);
    expect(await store.passwordsNudge()).toMatchObject({ shown: false, active: true });
    browser.windows.push({ id: 1, focused: true, state: "normal", left: 0, top: 0, width: 1200, height: 800 });
    await retryNudgePage();
    await retryNudgePage();
    expect(pagesOpened()).toBe(1);
});

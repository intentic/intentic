import { EventEmitter } from "node:events";
import { unstubbed } from "@intentic/testing";
import type { CDPSession, Page, Request } from "playwright";
import {
    freshNavigation,
    loadingChanged,
    navigationCommitted,
    navigationFailed,
    navigationFields,
    navigationStarted,
    type NavigationState,
    watchLoading,
    watchNavigation,
} from "./page-navigation.js";

// A request is only ever compared by identity, so a labelled object stands for one.
interface FakeRequest {
    readonly label: string;
}
const request = (label: string): FakeRequest => ({ label });
const fresh = (): NavigationState<FakeRequest> => freshNavigation<FakeRequest>();

const ERROR_PAGE = "chrome-error://chromewebdata/";

describe("a tab between two addresses", () => {
    test("waits on the hop it is at since it set off, starts its own clock when replaced, and rests once arrived", () => {
        const state = fresh();
        const first = request("first");
        expect(loadingChanged(state, true)).toBe(true);
        navigationStarted(state, first, "http://komodo/auth/login", null, 1_000);
        navigationStarted(state, request("redirected"), "http://gitlab/oauth/authorize", first, 1_400);
        expect(navigationFields(state, "http://komodo/login")).toEqual({
            url: "http://komodo/login",
            loading: true,
            navigation: { url: "http://gitlab/oauth/authorize", since: 1_000 },
        });
        navigationStarted(state, request("another"), "http://b/", null, 2_000);
        expect(navigationFields(state, "http://komodo/login").navigation).toEqual({ url: "http://b/", since: 2_000 });
        navigationCommitted(state, "http://b/");
        expect(navigationFields(state, "http://b/")).toEqual({ url: "http://b/", loading: true });
        expect(loadingChanged(state, false)).toBe(true);
        expect(navigationFields(state, "http://b/")).toEqual({ url: "http://b/" });
    });

    test("stopping with nothing committed (the stop button, a 204, a download) leaves nothing in flight", () => {
        const state = fresh();
        loadingChanged(state, true);
        navigationStarted(state, request("first"), "http://slow/", null, 1_000);
        expect(loadingChanged(state, false)).toBe(true);
        expect(navigationFields(state, "http://start/")).toEqual({ url: "http://start/" });
        expect(loadingChanged(state, false)).toBe(false);
    });

    test("a failure shows the address that failed and why, only while the page is Chromium's error page", () => {
        const state = fresh();
        const going = request("first");
        navigationStarted(state, going, "http://gone/", null, 1_000);
        // Another request's failure is not the navigation's.
        expect(navigationFailed(state, request("other"), "http://gone/", "net::ERR_FAILED")).toBe(false);
        expect(navigationFailed(state, going, "http://gone/", "net::ERR_CONNECTION_TIMED_OUT")).toBe(true);
        // One that left the page where it was (a blocked request) has no error to tell.
        expect(navigationFields(state, "http://start/")).toEqual({ url: "http://start/" });
        navigationCommitted(state, ERROR_PAGE);
        expect(navigationFields(state, ERROR_PAGE)).toEqual({ url: "http://gone/", error: "net::ERR_CONNECTION_TIMED_OUT" });
        // Arriving anywhere else forgets it.
        navigationCommitted(state, "http://back/");
        expect(navigationFields(state, ERROR_PAGE)).toEqual({ url: ERROR_PAGE });
    });

    test("an aborted navigation (stopped, replaced, a download) is no failure", () => {
        const state = fresh();
        const going = request("first");
        navigationStarted(state, going, "http://file/download", null, 1_000);
        expect(navigationFailed(state, going, "http://file/download", "net::ERR_ABORTED")).toBe(true);
        expect(navigationFields(state, ERROR_PAGE)).toEqual({ url: ERROR_PAGE });
    });
});

// Playwright hands every request of a page to a listener for one, and keeps it: a page's modules and images are not to
// be handed over once its navigation has committed.
describe("the requests of a page", () => {
    const MAIN = "F0";
    const watched = async (navigating: boolean) => {
        const [page, session] = [new EventEmitter(), new EventEmitter()];
        const state = freshNavigation();
        // SAFETY: watchNavigation listens and stops listening, which is all of a page it touches.
        const hear = watchNavigation(page as unknown as Page, state, () => undefined);
        const heard = (): boolean => page.listenerCount("request") + page.listenerCount("requestfailed") === 2;
        const atFirst = heard();
        if (navigating) {
            navigationStarted(state, unstubbed<Request>("request", {}), "http://slow/", null, 1_000);
        }
        const send = async () => ({ frameTree: { frame: { id: MAIN } } });
        // SAFETY: watchLoading listens on the session and sends it getFrameTree alone.
        await watchLoading(Object.assign(session, { send }) as unknown as CDPSession, state, () => undefined, hear);
        return { session, heard, atFirst };
    };

    test("are heard until Chromium is asked, and then while a navigation is under way", async () => {
        const { session, heard, atFirst } = await watched(false);
        expect([atFirst, heard()]).toEqual([true, false]);
        session.emit("Page.frameStartedNavigating", { frameId: MAIN, navigationType: "differentDocument" });
        expect(heard()).toBe(true);
        session.emit("Page.frameStartedLoading", { frameId: MAIN });
        session.emit("Page.frameNavigated", { frame: { id: MAIN } });
        expect(heard()).toBe(false);
        // One that comes to nothing: a download, or the stop button.
        session.emit("Page.frameStartedLoading", { frameId: MAIN });
        expect(heard()).toBe(true);
        session.emit("Page.frameStoppedLoading", { frameId: MAIN });
        expect(heard()).toBe(false);
    });

    test("are not heard for a frame's navigation or one within the page", async () => {
        const { session, heard } = await watched(false);
        session.emit("Page.frameStartedNavigating", { frameId: "F1", navigationType: "differentDocument" });
        session.emit("Page.frameStartedLoading", { frameId: "F1" });
        session.emit("Page.frameStartedNavigating", { frameId: MAIN, navigationType: "sameDocument" });
        session.emit("Page.frameStartedNavigating", { frameId: MAIN, navigationType: "historySameDocument" });
        expect(heard()).toBe(false);
    });

    test("stay heard past the asking where a navigation is already under way", async () => {
        const { session, heard } = await watched(true);
        expect(heard()).toBe(true);
        session.emit("Page.frameNavigated", { frame: { id: MAIN } });
        expect(heard()).toBe(false);
    });
});

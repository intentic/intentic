import { chromium } from "playwright";
import { browserSessionFixture } from "./browser-sessions.testing.js";
import { browserSessionContext, closeBrowserSession, listBrowserSessions, openBrowserSession } from "./browser-sessions.js";
import * as feed from "../../seams/runtime-feed.js";

test("closing the active tab announces the remaining tab strip", async () => {
    const fixture = browserSessionFixture();
    const attach = jest.spyOn(chromium, "connectOverCDP").mockResolvedValue(fixture.browser);
    const publish = jest.spyOn(feed, "publishRuntimeChange");
    const name = openBrowserSession({ sessionId: "c105ed00-2222", server: "web", port: 43210 })!;
    try {
        await browserSessionContext(name);
        await Promise.resolve();
        publish.mockClear();
        fixture.second.events.emit("close");
        expect(listBrowserSessions().find((session) => session.name === name)?.pages).toEqual([
            { id: "p1", url: "about:blank", active: true },
        ]);
        expect(publish).toHaveBeenCalledWith("browsers");
        publish.mockClear();
        fixture.first.events.emit("close");
        expect(listBrowserSessions().find((session) => session.name === name)?.pages).toEqual([]);
        expect(publish).toHaveBeenCalledWith("browsers");
        publish.mockClear();
        openBrowserSession({ sessionId: "c105ed00-2222", server: "web", port: 43210 });
        expect(publish).toHaveBeenCalledWith("browsers");
    } finally {
        await closeBrowserSession(name);
        attach.mockRestore();
        publish.mockRestore();
    }
});

test("pruning an expired browser announces its disappearance", async () => {
    const fixture = browserSessionFixture();
    const attach = jest.spyOn(chromium, "connectOverCDP").mockResolvedValue(fixture.browser);
    const publish = jest.spyOn(feed, "publishRuntimeChange");
    const name = openBrowserSession({ sessionId: "e7f1eed0-2222", server: "web", port: 43211 })!;
    const clock = jest.spyOn(Date, "now");
    try {
        await browserSessionContext(name);
        await closeBrowserSession(name);
        const finishedAt = listBrowserSessions().find((session) => session.name === name)!.finishedAt!;
        publish.mockClear();
        clock.mockReturnValue(finishedAt + 2 * 3_600_000);
        expect(listBrowserSessions().map((session) => session.name)).not.toContain(name);
        expect(publish).toHaveBeenCalledWith("browsers");
    } finally {
        clock.mockRestore();
        publish.mockRestore();
        attach.mockRestore();
    }
});

test("a session closed while it was still connecting lets go of the connection that lands after", async () => {
    const fixture = browserSessionFixture();
    let closed = 0;
    const close = jest.spyOn(fixture.browser, "close").mockImplementation(async () => {
        closed += 1;
    });
    let connected: () => void = () => undefined;
    const attach = jest.spyOn(chromium, "connectOverCDP").mockImplementation(
        () =>
            new Promise((resolve) => {
                connected = () => resolve(fixture.browser);
            }),
    );
    const name = openBrowserSession({ sessionId: "1a7ec0de-2222", server: "web", port: 43212 })!;
    try {
        const attached = browserSessionContext(name);
        while (attach.mock.calls.length === 0) {
            await new Promise((resolve) => setImmediate(resolve));
        }
        await closeBrowserSession(name);
        connected();
        expect(await attached).toBeUndefined();
        expect(closed).toBe(1);
        expect(listBrowserSessions().find((session) => session.name === name)?.pages).toEqual([]);
    } finally {
        await closeBrowserSession(name);
        attach.mockRestore();
        close.mockRestore();
    }
});

test("a window keeps its open tabs and only the newest fifty it closed, and its strip still ends where it did", async () => {
    const fixture = browserSessionFixture();
    const attach = jest.spyOn(chromium, "connectOverCDP").mockResolvedValue(fixture.browser);
    const name = openBrowserSession({ sessionId: "c105edff-2222", server: "web", port: 43213 })!;
    const listed = () => listBrowserSessions().find((session) => session.name === name)?.pages ?? [];
    try {
        await browserSessionContext(name);
        for (let tab = 0; tab < 80; tab++) {
            fixture.open().events.emit("close");
        }
        expect(listed().map((page) => page.id)).toEqual(["p1", "p2"]);
        await closeBrowserSession(name);
        // The two still open, then the last fifty closed before the one it ended on, and that one.
        const ids = listed().map((page) => page.id);
        expect(ids).toEqual(["p1", "p2", ...Array.from({ length: 51 }, (_, at) => `p${32 + at}`)]);
        expect(listed().find((page) => page.active)?.id).toBe("p82");
    } finally {
        await closeBrowserSession(name);
        attach.mockRestore();
    }
});

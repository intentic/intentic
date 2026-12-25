import type { BrowserPage, BrowserSession } from "@intentic/sandbox-contract/schemas/terminal";
import { ownTabsOf } from "./own-tabs.js";

const savedAt = 1_700_000_000_000;

const window = (pages: readonly BrowserPage[]): BrowserSession => ({
    name: "browser-own",
    label: "Your browser",
    server: "_own",
    running: true,
    activityAt: savedAt,
    own: true,
    pages: [...pages],
});

describe("the person's own window, as its restore keeps it", () => {
    test("its tabs in strip order with their names and icons, blank ones left out, and which of those kept was in front", () => {
        const kept = ownTabsOf(
            window([
                { id: "p0", url: "about:blank", active: false },
                { id: "p1", url: "https://one.test/", title: "One", favicon: "data:image/png;base64,AA==", active: false },
                { id: "p2", url: "https://two.test/", active: true },
                { id: "p3", url: "https://three.test/", title: "Three", active: false },
            ]),
            savedAt,
        );
        expect(kept).toEqual({
            tabs: [
                { url: "https://one.test/", title: "One", favicon: "data:image/png;base64,AA==" },
                { url: "https://two.test/" },
                { url: "https://three.test/", title: "Three" },
            ],
            front: 1,
            savedAt,
        });
    });

    test("a blank tab in front leaves the first kept one to stand for it", () => {
        const kept = ownTabsOf(
            window([
                { id: "p1", url: "https://one.test/", active: false },
                { id: "p2", url: "", active: true },
            ]),
            savedAt,
        );
        expect(kept).toEqual({ tabs: [{ url: "https://one.test/" }], front: 0, savedAt });
        expect(ownTabsOf(window([]), savedAt)).toEqual({ tabs: [], front: 0, savedAt });
    });
});

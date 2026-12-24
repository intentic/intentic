import type { RuntimeDomain } from "@intentic/sandbox-contract/state/runtime-state";
import { waitFor } from "@intentic/testing/bun";
import { onRuntimeChange, publishRuntimeChange } from "../../seams/runtime-feed.js";
import { filesMoveNeedsYou, startNeedsYouPush } from "./needs-you-push.js";

// An editor or a phone drawing "Needs you" listens to one domain, so everything the list stands on has to reach it.

test("hears a file behind one of the list's reads, and no other file", () => {
    expect(filesMoveNeedsYou([".intentic/config/settings.json"])).toBe(true);
    expect(filesMoveNeedsYou([".intentic/config/capabilities.json"])).toBe(true);
    expect(filesMoveNeedsYou(["shop/src/index.ts"])).toBe(false);
    // Nothing named means anything may have moved.
    expect(filesMoveNeedsYou([])).toBe(true);
});

test("says the list moved when a domain it stands on does", async () => {
    const heard: RuntimeDomain[] = [];
    const stops = [startNeedsYouPush(() => () => {}), onRuntimeChange((domains) => heard.push(...domains))];
    try {
        publishRuntimeChange("panels");
        publishRuntimeChange("messages");
        await waitFor(() => expect(heard).toContain("needs-you"));
        expect(heard.filter((domain) => domain === "needs-you")).toHaveLength(1);
    } finally {
        for (const stop of stops) {
            stop();
        }
    }
});

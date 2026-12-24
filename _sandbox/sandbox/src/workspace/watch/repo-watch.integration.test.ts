import { waitFor } from "@intentic/testing/bun";
import pino from "pino";
import { diskTree } from "../disk-tree.testing.js";
import { startRepoWatch, subscribeRepoChanges } from "./repo-watch.js";

// An editor's /events stream subscribes while boot is still under way, before the watch exists; it must hear the
// repo set once the watch is up, rather than have subscribed to nothing for the life of its connection.
test("a subscriber taken before the watch starts hears the repos it finds afterwards", async () => {
    const heard: string[][] = [];
    const unsubscribe = subscribeRepoChanges((repos) => heard.push(repos));
    const stop = startRepoWatch(await diskTree({ "app/.git/HEAD": "ref: refs/heads/main\n" }), pino({ level: "silent" }));
    try {
        await waitFor(() => expect(heard.flat()).toContain("app"), { timeout: 10_000 });
    } finally {
        stop();
        unsubscribe();
    }
});

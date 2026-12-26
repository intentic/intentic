import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { onRuntimeChange } from "../seams/runtime-feed.js";
import { clearVersionCache, probeAll } from "./version-probe.js";

afterEach(() => clearVersionCache());

// Some sixty programs were started, and waited for, on each opening of the Environment page.
test("a tool past its window reads as it last answered while it is asked again, and a new version is said", async () => {
    const tool = join(mkdtempSync(join(tmpdir(), "probe-")), "tool");
    const says = (version: string): void => writeFileSync(tool, `#!/bin/sh\necho tool ${version}\n`, { mode: 0o755 });
    const read = async (): Promise<string | undefined> => (await probeAll([tool])).get(tool)?.version;
    const news: string[] = [];
    const stop = onRuntimeChange((domains) => news.push(...domains));
    try {
        says("1.0.0");
        expect(await read()).toBe("1.0.0");
        says("1.1.0");
        expect(await read()).toBe("1.0.0");
        jest.setSystemTime(Date.now() + 6 * 60_000);
        expect(await read()).toBe("1.0.0");
        await waitFor(() => expect(news).toContain("environment"));
        expect(await read()).toBe("1.1.0");
    } finally {
        jest.setSystemTime();
        stop();
    }
});

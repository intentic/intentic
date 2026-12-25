import { collapseDriftPaths, dpkgInstallsSince, installLive, nextWalkLimit, WALK_LIMIT_MS } from "./drift.js";

test("dpkg's log names what was installed since the container's birth: not the image build's, an upgrade, or one taken back", () => {
    const log = [
        "2026-08-20 09:00:00 startup packages configure",
        "2026-08-20 09:00:01 install ffmpeg:amd64 <none> 7:5.1.6",
        "2026-08-25 13:27:40 install xdg-utils:all <none> 1.1.3-4.1",
        "2026-08-25 13:27:41 status installed xdg-utils:all 1.1.3-4.1",
        "2026-08-25 13:28:00 install p7zip-full:amd64 <none> 16.02",
        "2026-08-25 13:29:00 upgrade curl:amd64 7.88.1 7.88.2",
        "2026-08-25 13:30:00 install sl:amd64 <none> 5.02",
        "2026-08-25 13:31:00 remove sl:amd64 5.02 <none>",
        "2026-08-25 13:32:00 install xdg-utils:all <none> 1.1.3-4.1",
    ].join("\n");
    expect(dpkgInstallsSince(log, Date.parse("2026-08-24T00:00:00"))).toEqual(["xdg-utils", "p7zip-full"]);
});

test("new binaries stay itemized, a bulk download is the shallowest directory that names it, and the list is capped", () => {
    const pak = (index: number) => `/root/.cache/ms-playwright/chromium-1234/chrome-linux/locales/${index}.pak`;
    expect(collapseDriftPaths(["/usr/local/bin/bun", "/usr/local/lib/python3.11/dist-packages/yaml/__init__.py", ...Array.from({ length: 20 }, (_, index) => pak(index))])).toEqual([
        "/root/.cache/ms-playwright/chromium-1234/ (20 files)",
        "/usr/local/bin/bun",
        "/usr/local/lib/python3.11/dist-packages/yaml/__init__.py",
    ]);
    const many = collapseDriftPaths(Array.from({ length: 45 }, (_, index) => `/usr/local/bin/tool-${String(index).padStart(2, "0")}`), 40);
    expect(many).toHaveLength(41);
    expect(many.at(-1)).toBe("… and 5 more");
});

test("a walk that ran out of time gets twice as long next time, up to eight minutes; one that finished keeps room for itself", () => {
    expect(nextWalkLimit(WALK_LIMIT_MS, true)).toBe(120_000);
    expect(nextWalkLimit(480_000, true)).toBe(480_000);
    expect(nextWalkLimit(240_000, false, 90_000)).toBe(180_000);
    expect(nextWalkLimit(480_000, false, 20_000)).toBe(60_000);
    expect(nextWalkLimit(480_000, false, 400_000)).toBe(480_000);
});

test("an apt install is live when dpkg logged it, a pip one when a path has it under either spelling", async () => {
    const drift = { bornAt: 0, at: 0, apt: ["xdg-utils"], paths: ["/usr/local/lib/python3.11/dist-packages/code_review_graph/cli.py"] };
    expect(await installLive({ kind: "apt", tool: "xdg-utils" }, drift)).toBe(true);
    expect(await installLive({ kind: "apt", tool: "nsis" }, drift)).toBe(false);
    expect(await installLive({ kind: "pip", tool: "code-review-graph" }, drift)).toBe(true);
    expect(await installLive({ kind: "pip", tool: "requests" }, drift)).toBe(false);
});

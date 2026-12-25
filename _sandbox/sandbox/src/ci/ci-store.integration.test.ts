import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileCiStore } from "./ci-store.js";

const pathIn = (): string => join(mkdtempSync(join(tmpdir(), "ci-store-")), "ci.json");

test("two first readers get one webhook secret, and a later boot reads the same", async () => {
    const path = pathIn();
    const store = fileCiStore(path);
    const [first, second] = await Promise.all([store.secret(), store.secret()]);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect([second, await fileCiStore(path).secret()]).toEqual([first, first]);
});

test("the last conclusion is kept per repo and branch, the oldest-touched dropped past the cap", async () => {
    const path = pathIn();
    const full = Array.from({ length: 200 }, (_, at) => [`web\nbranch-${at}`, { status: "failed", at }]);
    await writeFile(path, JSON.stringify({ secret: "s", conclusions: Object.fromEntries(full) }));
    const store = fileCiStore(path);
    await store.recordConclusion("web", "branch-0", "success", 300);
    await store.recordConclusion("api", "branch-0", "failed", 301);
    expect(await store.lastConclusion("web", "branch-0")).toBe("success");
    expect(await store.lastConclusion("api", "branch-0")).toBe("failed");
    expect(await store.lastConclusion("web", "branch-1")).toBeUndefined();
    expect(await store.lastConclusion("web", "branch-2")).toBe("failed");
});

// The file as releases before 2026-09-28 wrote it: main's failure in the shape it shared with a failed push's, under
// `reds`, its passes under `greens`. Read now only by the hand-over to the extension that took main's repair over
// (2026-11-26), which leaves the file in the same write.
test("main's repair state from an earlier release is handed over once in today's shape, and leaves the file as it goes", async () => {
    const path = pathIn();
    const finding = { id: "f", source: "CI", text: "verify-core" };
    await writeFile(
        path,
        JSON.stringify({
            secret: "s",
            conclusions: { "web\nmain": { status: "failed", at: 3 } },
            reds: {
                "web\nmain": {
                    since: 1,
                    findings: [{ ...finding, path: "src/a.ts", command: "pnpm test", recheckable: true, gate: "code", commit: { sha: "c1", subject: "Fix" } }],
                    decisions: [
                        { kind: "fix-up", conversationId: "fix-web-14", at: 2 },
                        { kind: "resolved", at: 3, findings: ["f"], detail: "A later measurement no longer printed them." },
                        { kind: "dismissed", at: 4, findings: ["f"] },
                    ],
                    firstRunId: 40,
                    runId: 41,
                    count: 2,
                },
            },
            greens: { "web\nmain": { CodeQL: 39 } },
            fleetReruns: { web: [39] },
            ownerSteps: { "ci-fix-web-40": { step: "Fill the field.", at: 4 } },
        }),
    );
    expect(await fileCiStore(path).handOverRepair("intentic.pipelines", 9)).toEqual({
        failures: {
            "web\nmain": {
                since: 1,
                findings: [finding],
                decisions: [
                    { kind: "fix-up", conversationId: "fix-web-14", at: 2 },
                    { kind: "reported", at: 3, detail: "A later measurement no longer printed them." },
                    { kind: "reported", at: 4 },
                ],
                firstRunId: 40,
                runId: 41,
                count: 2,
                workflows: {},
                spans: {},
                heard: [],
                turns: 0,
                changed: false,
            },
        },
        passes: { "web\nmain": { CodeQL: 39 } },
        fleetReruns: { web: [39] },
        ownerSteps: { "ci-fix-web-40": { step: "Fill the field.", at: 4 } },
    });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
        secret: "s",
        conclusions: { "web\nmain": { status: "failed", at: 3 } },
        repairHandedOver: { extension: "intentic.pipelines", at: 9 },
    });
    expect(await fileCiStore(path).handOverRepair("intentic.other", 10)).toBeUndefined();
});

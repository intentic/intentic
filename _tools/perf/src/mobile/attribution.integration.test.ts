import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attribute } from "./attribution.js";

// A profile of a minified bundle names `n` in `index-x.js:1`; its sourcemap is what turns that back into a source file.
it("adds each sample's self time to the source its frame maps to, and keeps idle and engine time apart", () => {
    const assets = mkdtempSync(join(tmpdir(), "perf-mobile-attribution-"));
    // Line 0: column 0 is a.ts:1, column 10 is b.js:5 named `run`. Line 1: column 4 is a.ts:3, counted back from b.js:5.
    const map = { sources: ["../../_editor/web/src/features/chat/a.ts", "../../node_modules/.pnpm/zod@4/node_modules/zod/b.js"], names: ["run"], mappings: "AAAA,UCIAA;IDFA" };
    writeFileSync(join(assets, "index-x.js.map"), JSON.stringify(map));
    const frame = (functionName: string, lineNumber = 0, columnNumber = 0, url = "http://x/demo/assets/index-x.js") => ({ functionName, url, lineNumber, columnNumber });
    const frames = [frame("(idle)", 0, 0, ""), frame("(program)", 0, 0, ""), frame("n", 0, 3), frame("t", 0, 12), frame("e", 1, 9), frame("early", 1, 0), frame("other", 0, 0, "http://x/unmapped.js")];
    const samples = [1, 2, 3, 3, 4, 5, 6, 7];
    const profile = { nodes: frames.map((callFrame, index) => ({ id: index + 1, callFrame })), samples, timeDeltas: [5, 2, 4, 4, 7, 6, 3, 1].map((ms) => ms * 1000) };

    const where = attribute(profile, assets);
    rmSync(assets, { recursive: true });
    expect(where).toEqual({
        totalMs: 32,
        idleMs: 5,
        engineMs: 2,
        byArea: [["_editor/web/src/features/chat", 14], ["npm:zod", 7], ["index-x.js", 3], ["unmapped.js", 1]],
        byFunction: [
            ["_editor/web/src/features/chat/a.ts:1 n", 8],
            ["node_modules/.pnpm/zod@4/node_modules/zod/b.js:5 run", 7],
            ["_editor/web/src/features/chat/a.ts:3 e", 6],
            ["index-x.js early", 3],
            ["unmapped.js other", 1],
        ],
    });
});

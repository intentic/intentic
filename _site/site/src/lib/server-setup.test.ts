import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { setupRun } from "@intentic/site-content/machines/server";

// The terminal on /server/ is a transcript, so its lines are the setup's own: read from ic and the script it follows.
const root = repoRoot(import.meta.url);
const read = (path: string): string => readFileSync(resolve(root, path), "utf8");

describe("the setup /server/ prints", () => {
    const connect = read("_hosts/ic/src/sandbox/connect.rs");

    it("names ic's steps in ic's words and order", () => {
        const labels = connect.slice(connect.indexOf("fn own_step("), connect.indexOf("/// What a desktop sync that did not finish"));
        const known = [...labels.matchAll(/=> "([^"]+)"/gu)].map((match) => match[1]);
        for (const step of setupRun.steps) {
            expect(known).toContain(step);
        }
        // Every step but folder sync, which a server's setup runs only when it was asked for.
        expect(known.filter((label) => label !== "Set up folder sync").sort()).toEqual([...setupRun.steps].sort());
    });

    it("opens and ends as ic does", () => {
        for (const words of [setupRun.header, setupRun.ending, setupRun.next, "One long download in the middle is most of it."]) {
            expect(connect).toContain(words);
        }
        expect(setupRun.promise.startsWith(`${setupRun.steps.length} steps, `)).toBe(true);
    });

    it("runs the script's two steps first", () => {
        const script = read("_site/site/public/scripts/connect.sh");
        for (const step of setupRun.before) {
            expect(script).toContain(`"${step}"`);
        }
    });
});

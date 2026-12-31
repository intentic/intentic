import type { Health } from "@intentic/testing/sandbox-box";
import { createBox, faultCase, FILE_READ, seconds, sleep } from "../case.js";

// Found first on the daemon's PATH, and it never answers.
const HUNG_GIT = "#!/bin/sh\nexec sleep 86400\n";

const ROUTES = {
    files: FILE_READ,
    terminals: "/system/terminals",
    settings: "/settings",
    agents: "/agents",
    extensions: "/extensions",
    automations: "/automations",
} as const;
type Area = keyof typeof ROUTES;
const AREAS = Object.keys(ROUTES) as readonly Area[];
// What an owner needs to get at their work, and none of it is git's.
const FIRST: readonly Area[] = ["files", "terminals", "settings"];
const FIRST_WITHIN_MS = 30_000;
// Past the five minutes a git step of the boot may take (_sandbox/sandbox/src/bootstrap), and the short ones after it.
const GIVES_UP_WITHIN_MS = 360_000;

const overWith = ({ boot }: Health): boolean =>
    boot?.ready === true || (boot?.areas !== undefined && Object.values(boot.areas).every((state) => state !== "opening"));

export const bootGitHangs = faultCase({
    name: "boot-git-hangs",
    breaks: "git hangs from the first moment of a start",
    checks: {
        first: {
            expect: `files, terminals and settings open within ${seconds(FIRST_WITHIN_MS)}`,
            today: "fails",
            because: "every data route waits behind one gate until each boot step is done",
            holdsWith: ["boot-areas"],
        },
        givesUp: {
            expect: `the start gives up on the hung step within ${seconds(GIVES_UP_WITHIN_MS)}`,
            today: "fails",
            because: "no boot step has a deadline, and git is run without a timeout",
            holdsWith: ["boot-areas"],
        },
        names: { expect: "/health answers and names the step it is stuck at", today: "holds" },
    },
    run: async (bench) => {
        const box = await createBox(bench, "boot-git-hangs", {
            files: [
                { to: "/usr/local/bin/git", content: HUNG_GIT, mode: 0o755 },
                { to: "/work/faults.txt", content: "still here\n" },
            ],
        });
        await box.start();
        const { hand } = box;
        const from = await hand.now();
        await Promise.all(AREAS.map((area) => hand.watch(area, { path: ROUTES[area], timeoutMs: 1_000, everyMs: 500 })));
        let health: Health = {};
        let overAt: number | undefined;
        while (overAt === undefined && (await hand.now()) - from < GIVES_UP_WITHIN_MS) {
            await sleep(500);
            health = await hand.json<Health>({ path: "/health" }).catch(() => health);
            overAt = overWith(health) ? await hand.now() : undefined;
        }
        const opened = new Map(
            await Promise.all(
                AREAS.map(async (area) => {
                    const first = (await hand.watched(area)).find(({ status }) => status === 200);
                    return [area, first === undefined ? undefined : first.at - from] as const;
                }),
            ),
        );
        const stuckAt = (health.boot?.steps ?? []).filter(({ state }) => state === "running" || state === "failed").map(({ key }) => key);
        const says = AREAS.map((area) => {
            const at = opened.get(area);
            return `${area} ${at === undefined ? "never" : `after ${seconds(at)}`}`;
        }).join(", ");
        const gitAsked = (await hand.processes()).some(({ args }) => args.includes("/usr/local/bin/git") || args === "sleep 86400");
        if (!gitAsked && overAt !== undefined && stuckAt.length === 0) {
            throw new Error("the start never ran git, so nothing was made to hang");
        }
        return {
            first: { held: FIRST.every((area) => (opened.get(area) ?? Number.POSITIVE_INFINITY) <= FIRST_WITHIN_MS), saw: `opened: ${says}` },
            givesUp: {
                held: overAt !== undefined,
                saw: overAt === undefined ? `still starting after ${seconds(GIVES_UP_WITHIN_MS)}` : `over after ${seconds(overAt - from)}`,
            },
            names: { held: stuckAt.length > 0, saw: stuckAt.length > 0 ? `at ${stuckAt.join(", ")}` : "no step reads running or failed" },
        };
    },
});

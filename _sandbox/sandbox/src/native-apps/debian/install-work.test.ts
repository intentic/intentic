import type { AptStatus } from "./apt-status.js";
import { fetchPackage, removePackages } from "./install-work.js";
import type { JobContext } from "./jobs.js";

type Answer = { readonly output?: string; readonly statuses?: readonly AptStatus[] };

// A job's context whose apt answers each call from a script, by the call's first words.
const context = (script: (args: string) => Answer) => {
    const calls: string[] = [];
    const moves: Parameters<JobContext["move"]>[0][] = [];
    const value: JobContext = {
        move: (moved) => moves.push(moved),
        log: () => undefined,
        check: () => undefined,
        apt: async (args, onStatus) => {
            const said = args.join(" ");
            calls.push(said);
            const answer = script(said);
            for (const status of answer.statuses ?? []) {
                onStatus?.(status);
            }
            return { code: 0, output: answer.output ?? "" };
        },
        command: async () => ({ code: 0, output: "" }),
        download: async () => undefined,
        hold: async (work) => work(),
    };
    return { value, calls, moves };
};

describe("fetchPackage", () => {
    test("reads the lists, counts the download, then fetches it with its bytes as progress", async () => {
        const printed = "'http://deb/gimp.deb' gimp.deb 800 SHA256:a\n'http://deb/babl.deb' babl.deb 200 SHA256:b\n";
        const { value, moves } = context((args) =>
            args.includes("--print-uris") ? { output: printed } : args.includes("--download-only") ? { statuses: [{ kind: "download", percent: 50, words: "" }] } : {},
        );
        expect(await fetchPackage(value, { targets: ["gimp"], name: "GIMP" })).toEqual({ bytes: 1000, files: 2 });
        expect(moves).toContainEqual({ phase: "download", detail: undefined, progress: { done: 0, total: 1000 } });
        expect(moves).toContainEqual({ progress: { done: 500, total: 1000 } });
    });
});

describe("removePackages", () => {
    test("takes out the dependencies only this removal left unneeded, never older ones", async () => {
        let removed = false;
        const { value, calls } = context((args) => {
            if (args === "-s autoremove") {
                return { output: removed ? "Remv old-orphan [1]\nRemv libgimp3.0 [3]\nRemv libbabl [1]\n" : "Remv old-orphan [1]\n" };
            }
            removed = true;
            return {};
        });
        await removePackages(value, ["gimp"], "GIMP");
        expect(calls).toEqual(["-s autoremove", "remove -y gimp", "-s autoremove", "remove -y libgimp3.0 libbabl"]);
    });
});

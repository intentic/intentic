import type { AptStatus } from "./apt-status.js";
import { fetchPackage, installPackage, removePackages } from "./install-work.js";
import { JobFailure, type JobContext } from "./jobs.js";

type Answer = { readonly code?: number; readonly output?: string; readonly statuses?: readonly AptStatus[] };

// A job's context whose apt answers each call from a script, by the call's first words.
const context = (script: (args: string) => Answer) => {
    const calls: string[] = [];
    const moves: Parameters<JobContext["move"]>[0][] = [];
    const held: string[] = [];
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
            return { code: answer.code ?? 0, output: answer.output ?? "" };
        },
        command: async () => ({ code: 0, output: "" }),
        hold: async (work) => {
            held.push(calls.length.toString());
            return work();
        },
    };
    return { value, calls, moves, held };
};

describe("fetchPackage", () => {
    test("reads the lists, counts the download, then fetches it with its bytes as progress", async () => {
        const printed = "'http://deb/gimp.deb' gimp.deb 800 SHA256:a\n'http://deb/babl.deb' babl.deb 200 SHA256:b\n";
        const { value, calls, moves } = context((args) =>
            args.includes("--print-uris") ? { output: printed } : args.includes("--download-only") ? { statuses: [{ kind: "download", percent: 50, words: "" }] } : {},
        );
        expect(await fetchPackage(value, { target: "gimp", name: "GIMP" })).toEqual({ bytes: 1000, files: 2 });
        expect(calls).toEqual([
            "update",
            "install -y -qq --no-install-recommends --print-uris gimp",
            "install -y --no-install-recommends --download-only gimp",
        ]);
        expect(moves).toContainEqual({ phase: "download", detail: undefined, progress: { done: 0, total: 1000 } });
        expect(moves).toContainEqual({ progress: { done: 500, total: 1000 } });
    });

    test("skips the download when everything is here already", async () => {
        const { value, calls } = context(() => ({}));
        expect(await fetchPackage(value, { target: "gimp", name: "GIMP" })).toEqual({ bytes: 0, files: 0 });
        expect(calls).toHaveLength(2);
    });

    test("fails with apt's own error line", async () => {
        const { value } = context((args) => (args === "update" ? {} : { code: 100, output: "Reading package lists...\nE: Unable to locate package nope\n" }));
        const failed = await fetchPackage(value, { target: "nope", name: "Nope" }).catch((error: unknown) => error);
        expect(failed).toBeInstanceOf(JobFailure);
        expect(failed instanceof JobFailure ? failed.message : "").toBe("Working out what to download failed (apt-get exit 100): E: Unable to locate package nope");
    });
});

describe("installPackage", () => {
    test("installs while held, the dpkg step as the job's words", async () => {
        const { value, calls, moves, held } = context(() => ({ statuses: [{ kind: "install", item: "gimp", percent: 50, words: "Unpacking gimp (amd64)" }] }));
        await installPackage(value, { target: "gimp", name: "GIMP" });
        expect(calls).toEqual(["install -y --no-install-recommends gimp"]);
        expect(held).toHaveLength(1);
        expect(moves).toEqual([{ phase: "install", progress: undefined, detail: "Installing GIMP" }, { detail: "Unpacking gimp (amd64)" }]);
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

    test("does nothing more when the removal orphaned nothing", async () => {
        const { value, calls } = context(() => ({}));
        await removePackages(value, ["xterm"], "XTerm");
        expect(calls).toEqual(["-s autoremove", "remove -y xterm", "-s autoremove"]);
    });
});

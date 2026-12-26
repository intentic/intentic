import { WORKSPACE_ROOT } from "@intentic/constants";
import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import type { Pairing, SyncState } from "../config.js";
import { skippedPortsOf } from "../mirror.js";
import { sessionName, sessionsByName } from "../mutagen.js";
import { buildReport, scopedReport } from "../report.js";

// The resting state: build and installed match, so nothing here quietly tests a device behind itself.
const AGENT = { running: true, pid: 4242, build: "1.2.0", installed: "1.2.0" };

const pairing = (overrides: Partial<Pairing> & Pick<Pairing, "sandboxId">): Pairing => ({
    sandboxUrl: `https://${overrides.sandboxId}.example.dev`,
    mode: "sync",
    ...overrides,
});

// No Mutagen passed here: everything asserted (folder, ports, who's withheld) is decided before Mutagen would be
// consulted.
const report = (state: SyncState) => buildReport(state, undefined, AGENT, 1_700_000_000_000);

describe("buildReport", () => {
    // (2026-10-21) Nothing holding it is said too, as an empty list. Its absence is how the desktop app and the editor tell
    // an agent older than holds, whose Mutagen pause they read as the owner's: so a session Mutagen still had paused just
    // after a hold lifted read as the owner's Pause, with a Resume button, and a first copy as in before it had run.
    it("says nothing holds a pairing whose session Mutagen still has paused", () => {
        const listing = sessionsByName([{ name: sessionName("cm1"), paused: true, status: "disconnected", alpha: {}, beta: {}, ignore: {} }]);
        const project = pairing({ sandboxId: "cm1", localDir: "/home/me/code/app", remoteDir: `${WORKSPACE_ROOT}/app`, project: true });
        const built = buildReport({ pairings: [project] }, listing, AGENT, 1_700_000_000_000).pairings[0];
        expect(built?.paused).toBe(true);
        expect(built?.heldBy).toEqual([]);
    });

    // The skip set: a port that never reached localhost stays in the report saying why, not silently absent.
    it("reports the ports that lost as well as the ones that won", () => {
        const built = report({
            pairings: [
                pairing({
                    sandboxId: "work",
                    mirroredPorts: [{ port: 5173, host: "127.0.0.1", command: "node vite" }],
                    skippedPorts: [
                        { port: 6480, host: "127.0.0.1", reason: "held-by-sandbox", heldBy: "scratch", command: "node next" },
                        { port: 8080, host: "::1", reason: "busy" },
                        { port: 5440, host: "127.0.0.1", reason: "ignored", command: "postgres" },
                    ],
                }),
            ],
        });
        expect(built.ports).toEqual([
            { port: 5173, host: "127.0.0.1", sandboxId: "work", state: "mirrored", command: "node vite" },
            { port: 6480, host: "127.0.0.1", sandboxId: "work", state: "held-by-sandbox", heldBy: "scratch", command: "node next" },
            // No heldBy ⇒ something on the machine that is not one of our sandboxes has the port.
            { port: 8080, host: "::1", sandboxId: "work", state: "busy", heldBy: undefined, command: undefined },
            // Somebody's own choice, carried as its own state: a reader must never be shown this as a contest lost.
            { port: 5440, host: "127.0.0.1", sandboxId: "work", state: "ignored", heldBy: undefined, command: "postgres" },
        ]);
    });

    // ONE LISTING SERVES EVERY PAIRING: the sessions are read once per report and looked up by name. A pairing whose
    // session the daemon does not hold reads as no status, never a guessed one.
    it("reads each pairing's file sync off one listing of every session", () => {
        const listing = sessionsByName([
            // Mutagen leaves its zero status out of the JSON, and that zero is "disconnected".
            { name: "intentic-work", alpha: {}, beta: {}, ignore: {} },
            { name: "someone-elses", status: "watching", alpha: {}, beta: {}, ignore: {} },
        ]);
        const built = buildReport(
            { pairings: [pairing({ sandboxId: "work", localDir: "/home/me/intentic/work" }), pairing({ sandboxId: "gone", localDir: "/home/me/intentic/gone" })] },
            listing,
            AGENT,
            1,
        );
        expect(built.pairings.map((entry) => [entry.sandboxId, entry.mutagenStatus])).toEqual([
            ["work", "disconnected"],
            ["gone", undefined],
        ]);
    });

    // Said even when off, since a report without it is how a reader tells an older agent, which copies by itself. A
    // session of it that is not paused is a copy being made; one left over where nobody wants a copy is not.
    it("says how the copy of the sandbox's own state stands, wanted or not, and never for a project or ports alone", () => {
        const state = (name: string, paused: boolean) => ({ name: `intentic-${name}-state`, paused, alpha: {}, beta: {}, ignore: {} });
        const built = buildReport(
            {
                pairings: [
                    pairing({ sandboxId: "off", localDir: "/w/off" }),
                    pairing({ sandboxId: "rests", localDir: "/w/rests", stateCopy: { wanted: true, run: 5, at: 9 } }),
                    pairing({ sandboxId: "copies", localDir: "/w/copies", stateCopy: { wanted: true, failure: "cut" } }),
                    pairing({ sandboxId: "project", localDir: "/w/p", remoteDir: `${WORKSPACE_ROOT}/p`, project: true }),
                    pairing({ sandboxId: "ports", mode: "mirror" }),
                ],
            },
            sessionsByName([state("off", false), state("rests", true), state("copies", false)]),
            AGENT,
            1,
        );
        expect(built.pairings.map((entry) => entry.stateCopy)).toEqual([
            { wanted: false },
            { wanted: true, run: 5, at: 9 },
            { wanted: true, failure: "cut", copying: true },
            undefined,
            undefined,
        ]);
        expect(report({ pairings: [pairing({ sandboxId: "off", localDir: "/w/off" })] }).pairings[0]?.stateCopy).toEqual({ wanted: false });
    });
});

describe("scopedReport", () => {
    const machine: SyncState = {
        pairings: [
            pairing({ sandboxId: "mine", localDir: "/home/me/intentic/mine", mirroredPorts: [{ port: 5173, host: "127.0.0.1" }] }),
            pairing({ sandboxId: "theirs", mode: "mirror", mirroredPorts: [{ port: 6480, host: "127.0.0.1" }] }),
        ],
    };

    // A sandbox is told about its own pairing and nothing else; the rule that lets a report cross the network.
    it("gives a sandbox its own pairing and none of its siblings'", () => {
        const scoped = scopedReport(report(machine), "mine");
        expect(scoped.pairings.map((entry) => entry.sandboxId)).toEqual(["mine"]);
        expect(scoped.ports.map((port) => port.port)).toEqual([5173]);
    });

    // A collaborator mirroring one port must not hand the sandbox owner a map of their machine; a "mirror" pairing
    // has no localDir at all, so scoping is the withholding.
    it("carries no local folder to a sandbox that only mirrors ports", () => {
        const scoped = scopedReport(report(machine), "theirs");
        expect(scoped.pairings).toEqual([{ sandboxId: "theirs", mode: "mirror", localDir: undefined, slug: "theirs", mirroring: "on", heldBy: [] }]);
        expect(scoped.ports.map((port) => port.sandboxId)).toEqual(["theirs"]);
    });
});

// The skip set is derived from what reconcile already decided: every desired port not mirrored is a skip, and
// claimedBy separates a sibling sandbox's win from something else holding it.
describe("skippedPortsOf", () => {
    const summary = (port: number, command?: string): PortSummary => ({
        port,
        host: "127.0.0.1",
        forwardable: true,
        kind: "workspace",
        title: "Vite dev server",
        purpose: "Started in one of your terminals.",
        origin: "terminal",
        forwarded: false,
        command,
    });


    // A set-aside port stays in the list, the only row the switch can be thrown back from, and names no winner even when
    // another sandbox holds the number: that pass never entered the contest.
    it("names the sandbox that took a port, leaves a foreign process unnamed, and files an ignored port as ignored", () => {
        const taken = new Map([[6480, "scratch"], [5440, "scratch"]]);
        expect(skippedPortsOf([summary(6480, "node next"), summary(8080), summary(5440, "postgres")], [], taken, new Set([5440]))).toEqual([
            { port: 6480, host: "127.0.0.1", reason: "held-by-sandbox", heldBy: "scratch", command: "node next" },
            { port: 8080, host: "127.0.0.1", reason: "busy", heldBy: undefined, command: undefined },
            { port: 5440, host: "127.0.0.1", reason: "ignored", heldBy: undefined, command: "postgres" },
        ]);
    });
});

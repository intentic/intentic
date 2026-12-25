import type { HostedBuildState, HostedBuildStatus, HostedSelfChanged } from "@intentic/api-contract/ingress";
import type { DeviceFlowLine } from "@intentic/sandbox-contract/schemas/devices";
import { refusedFetchError } from "@intentic/testing/real-failures";
import { type HostedSelfDoor, hostedSelfChange, hostedUpdate } from "./hosted-self-change.js";
import type { IngressAnswer } from "../platform-client.js";

const HASH = "a".repeat(64);
const STARTED = "2026-12-19T10:00:00.000Z";
const building: HostedBuildState = { state: "building", hash: HASH, startedAt: STARTED };

const ok = <T>(data: T): IngressAnswer<T> => ({ status: 200, data, refusal: undefined, body: JSON.stringify(data) });
const refused = <T>(status: number, refusal: string): IngressAnswer<T> => ({ status, data: undefined, refusal, body: "" });

// A door whose platform answers the change with `changed` and each build read with the next of `reads`.
const door = (changed: () => Promise<IngressAnswer<HostedSelfChanged>>, reads: HostedBuildStatus[] = []) => {
    let clock = 0;
    const sent: unknown[] = [];
    const subject: HostedSelfDoor = {
        change: async (body) => {
            sent.push(body);
            return changed();
        },
        build: async () => {
            const next = reads.shift();
            if (next === undefined) {
                throw new Error("no more reads");
            }
            return ok(next);
        },
        wait: async (ms) => {
            clock += ms;
        },
        now: () => clock,
        pollMs: 1_000,
        followMs: 10_000,
    };
    return { subject, sent };
};

const lines = async (flow: AsyncIterable<DeviceFlowLine>): Promise<DeviceFlowLine[]> => {
    const said: DeviceFlowLine[] = [];
    for await (const line of flow) {
        said.push(line);
    }
    return said;
};

describe("hostedSelfChange", () => {
    test("a restart the platform took ends with no terminal frame: the cutover the waits read as under way", async () => {
        const { subject, sent } = door(async () => ok({ ok: true, change: "restart" }));
        const said = await lines(hostedSelfChange(subject, { op: "update" }));
        expect(sent).toEqual([{ op: "update" }]);
        expect(said.map((line) => line.kind)).toEqual(["line"]);
    });

    test("a refusal is the platform's own words, as the terminal error that withdraws the resume ask", async () => {
        const { subject } = door(async () => refused(409, "this sandbox already runs the newest image intentic offers"));
        expect(await lines(hostedSelfChange(subject, { op: "update" }))).toEqual([
            { kind: "error", message: "this sandbox already runs the newest image intentic offers" },
        ]);
    });

    test("a platform from before the route says the press is the way, not an HTTP status", async () => {
        const { subject } = door(async () => refused(404, "the platform answered HTTP 404"));
        expect(await lines(hostedSelfChange(subject, { op: "update" }))).toEqual([
            { kind: "error", message: "intentic cannot change this sandbox by itself yet; press the button instead." },
        ]);
    });

    test("an unreachable platform is a refusal, never a cutover", async () => {
        const refusedConnection = await refusedFetchError();
        const { subject } = door(async () => {
            throw refusedConnection;
        });
        const said = await lines(hostedSelfChange(subject, { op: "update" }));
        expect(said).toEqual([{ kind: "error", message: `intentic could not be reached to ask for it: ${refusedConnection.message}` }]);
    });

    test("a build is followed to its end: built is the cutover, the swap at its end restarting this sandbox", async () => {
        const { subject } = door(async () => ok({ ok: true, change: "build", build: building }), [
            { build: building, applied: null },
            { build: { ...building, state: "built", finishedAt: STARTED }, applied: HASH },
        ]);
        const said = await lines(hostedSelfChange(subject, { op: "rebuild", hash: HASH, content: "FROM x" }));
        expect(said.map((line) => line.kind)).toEqual(["line", "line"]);
    });

    test("a build that fails, or is built but not switched to, ends in the platform's words", async () => {
        const failed = door(async () => ok({ ok: true, change: "build", build: building }), [
            { build: { ...building, state: "failed", error: "the build exited 1" }, applied: null },
        ]);
        expect(await lines(hostedSelfChange(failed.subject, { op: "rebuild", hash: HASH, content: "FROM x" }))).toContainEqual({
            kind: "error",
            message: "the build exited 1",
        });
        const kept = door(async () => ok({ ok: true, change: "build", build: { ...building, state: "built", error: "built, but the machine could not be switched to it: refused" } }));
        expect((await lines(hostedSelfChange(kept.subject, { op: "update" }))).at(-1)).toEqual({
            kind: "error",
            message: "built, but the machine could not be switched to it: refused",
        });
    });

    test("a build replaced by the owner's own press is theirs to finish", async () => {
        const { subject } = door(async () => ok({ ok: true, change: "build", build: building }), [
            { build: { ...building, startedAt: "2026-12-19T10:05:00.000Z" }, applied: null },
        ]);
        const said = await lines(hostedSelfChange(subject, { op: "update" }));
        expect(said.map((line) => line.kind)).toEqual(["line"]);
    });

    test("a build followed past its deadline is left to end as a cutover would", async () => {
        const reads = Array.from({ length: 20 }, (): HostedBuildStatus => ({ build: building, applied: null }));
        const { subject } = door(async () => ok({ ok: true, change: "build", build: building }), reads);
        const said = await lines(hostedSelfChange(subject, { op: "update" }));
        expect(said.map((line) => line.kind)).toEqual(["line"]);
    });
});

describe("hostedUpdate", () => {
    const recipe = { hash: HASH, content: "FROM ghcr.io/intentic/sandbox:stable\nRUN true\n" };
    const restarts = async (): Promise<IngressAnswer<HostedSelfChanged>> => ok({ ok: true, change: "restart" });

    test("asks for the update alone while no approved environment waits", async () => {
        const { subject, sent } = door(restarts);
        await lines(hostedUpdate(subject, undefined));
        expect(sent).toEqual([{ op: "update" }]);
    });

    test("asks for the waiting recipe's build instead, which the platform makes on the newest image", async () => {
        const { subject, sent } = door(restarts, [{ build: null, applied: null }]);
        await lines(hostedUpdate(subject, recipe));
        expect(sent).toEqual([{ op: "rebuild", ...recipe }]);
    });

    test("leaves behind a recipe that failed to build, so the release is not held back by it", async () => {
        const { subject, sent } = door(restarts, [{ build: { ...building, state: "failed", error: "no such package" }, applied: null }]);
        await lines(hostedUpdate(subject, recipe));
        expect(sent).toEqual([{ op: "update" }]);
    });

    test("tries it where the platform cannot say how the last build went", async () => {
        const { subject, sent } = door(restarts);
        await lines(hostedUpdate(subject, recipe));
        expect(sent).toEqual([{ op: "rebuild", ...recipe }]);
    });
});

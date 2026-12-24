import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { queryMachineMetric } from "./fly-metrics.js";
import {
    createApp,
    createVolume,
    createVolumeSnapshot,
    flyAuthorization,
    FlyError,
    getMachine,
    getMachineDetail,
    getVolume,
    isFlyCapacity,
    isFlyGone,
    isFlySnapshotPending,
} from "./fly.js";

// Fly answering every call with one body; the JSON bodies it was sent.
const flyAnswers = (payload: unknown, status = 200): unknown[] => {
    const sent: unknown[] = [];
    stubGlobal(`fetch`, async (_url: URL | string, init?: RequestInit) => {
        sent.push(typeof init?.body === `string` ? JSON.parse(init.body) : undefined);
        return new Response(JSON.stringify(payload), { status });
    });
    return sent;
};

const failureOf = async (work: Promise<unknown>): Promise<FlyError> => {
    const failure = await work.then(
        () => undefined,
        (error: unknown) => error,
    );
    if (!(failure instanceof FlyError)) {
        throw new Error(`expected a FlyError, got ${String(failure)}`);
    }
    return failure;
};

afterEach(() => {
    unstubAllGlobals();
});

it(`creates the app on its OWN network: hosted sandboxes must not share the org's 6PN`, async () => {
    const sent = flyAnswers({ id: `app1` });
    await createApp(`tok`, `intentic`, `intentic-sbx-abc`);
    expect(sent).toEqual([{ app_name: `intentic-sbx-abc`, org_slug: `intentic`, network: `intentic-sbx-abc` }]);
});

describe(`a call that failed`, () => {
    it(`fails a hung call as a status-less FlyError, so nothing reads it as "gone" or full`, async () => {
        // The deadline fires at once, and fetch rejects the way undici does when its signal aborts.
        const expired = AbortSignal.abort(new DOMException(`timed out`, `TimeoutError`));
        stubGlobal(
            `AbortSignal`,
            class extends AbortSignal {
                static override timeout(): AbortSignal {
                    return expired;
                }
            },
        );
        stubGlobal(`fetch`, (_url: URL | string, init?: RequestInit) => Promise.reject(init?.signal?.reason));
        const failure = await failureOf(getMachine(`tok`, `app`, `m1`));
        expect(failure.status).toBeUndefined();
        expect(failure.message).toMatch(/did not answer GET .*within 30s/);
        expect(isFlyGone(failure)).toBe(false);
    });

    it(`tells a transport failure apart from the deadline`, async () => {
        stubGlobal(`fetch`, () => Promise.reject(new TypeError(`fetch failed`)));
        expect(await failureOf(getMachine(`tok`, `app`, `m1`))).toMatchObject({
            status: undefined,
            message: expect.stringContaining(`could not be reached`),
        });
    });

    // Fly has no status code for an out-of-capacity refusal, so it is told by its text; a timeout quotes none of Fly's.
    it.each([
        [422, `You have reached the maximum number of machines for this app`, true],
        [422, `insufficient capacity in iad`, true],
        [401, `unauthorized`, false],
        [404, `no capacity record found`, false],
    ])(`reads HTTP %s "%s" as out of capacity: %s`, async (status, error, full) => {
        flyAnswers({ error }, status);
        const failure = await failureOf(createVolume(`tok`, `app`, `iad`, 20));
        expect(isFlyCapacity(failure)).toBe(full);
        // The operator's own token is named on a 401; anything else is Fly's sentence.
        expect(failure.message).toContain(status === 401 ? `HOSTED_FLY_API_TOKEN` : error);
    });

    it(`never reads a call without an answer as out of capacity`, () => {
        expect(isFlyCapacity(new FlyError(`Fly did not answer POST /capacity within 30s`))).toBe(false);
    });

    // Another precondition, or the same words without the status, is not one to wait out.
    it.each([
        [`snapshot is already scheduled at 2026-10-01T18:54:15Z`, 412, true],
        [`volume is not attached`, 412, false],
        [`snapshot is already scheduled at 2026-10-01T18:54:15Z`, undefined, false],
    ])(`reads "%s" (HTTP %s) as a snapshot pending: %s`, (words, status, pending) => {
        expect(isFlySnapshotPending(new FlyError(`Fly refused POST /x: failed_precondition: ${words}`, status))).toBe(pending);
    });
});

/* HOW A MACHINE LAST ENDED, off its newest exit event. The state gate tells a crash from a stop it did not make by it. */
it(`reads a machine's newest exit, and none for one that never exited`, async () => {
    flyAnswers({
        id: `m1`,
        state: `stopped`,
        events: [
            { type: `exit`, timestamp: 5, request: { exit_event: { exit_code: 143, requested_stop: true } } },
            { type: `start`, timestamp: 9 },
            { type: `exit`, timestamp: 7, request: { exit_event: { exit_code: 1, oom_killed: false } } },
        ],
    });
    expect(await getMachineDetail(`tok`, `app`, `m1`)).toMatchObject({ exitedAt: 7, exitCode: 1, requestedStop: false, oomKilled: false });
    flyAnswers({ id: `m1`, state: `started` });
    expect(await getMachineDetail(`tok`, `app`, `m1`)).toMatchObject({ exitedAt: undefined, exitCode: undefined, requestedStop: false });
});

describe(`volumes`, () => {
    // A mistyped key is a silent no-op at Fly, not a refusal, which is why the payload is asserted.
    it(`creates or restores a volume with Fly's own keys, and sends none that was not asked for`, async () => {
        const sent = flyAnswers({ id: `vol_2` });
        await createVolume(`tok`, `app`, `arn`, 25, {
            compute: { cpuKind: `shared`, cpus: 8, memoryMb: 8192 },
            snapshotRetention: 7,
        });
        await createVolume(`tok`, `app`, `iad`, 10, { snapshotId: `vs_1` });
        expect(sent).toEqual([
            {
                name: `data`,
                region: `arn`,
                size_gb: 25,
                snapshot_retention: 7,
                compute: { cpu_kind: `shared`, cpus: 8, memory_mb: 8192 },
            },
            { name: `data`, region: `iad`, size_gb: 10, snapshot_id: `vs_1` },
        ]);
    });

    // A volume mid-restore reports no blocks at all; answering 0 used would read as an empty disk, which it is not.
    it(`reads what is used of a volume from its block counts, and does not guess zero without them`, async () => {
        flyAnswers({ id: `vol_1`, size_gb: 10, state: `created`, block_size: 4096, blocks: 2_500_000, blocks_avail: 2_000_000 });
        expect(await getVolume(`tok`, `app`, `vol_1`)).toEqual({ id: `vol_1`, sizeGb: 10, state: `created`, usedBytes: 2_048_000_000 });
        flyAnswers({ id: `vol_1`, size_gb: 10, state: `restoring` });
        expect((await getVolume(`tok`, `app`, `vol_1`)).usedBytes).toBeUndefined();
    });

    /* WHAT FLY REALLY ANSWERS (live API, 2026-10-01): the backup job, whose `graph_id` is the snapshot's listed id. Its own
     * `id` is a job number; reading the answer as a listed snapshot failed every real migration. */
    it(`answers a snapshot on demand by the id Fly will list it under, and says so when Fly names none`, async () => {
        flyAnswers({
            Msg: { backup: { id: `486251`, state: `prepare`, finished_at: null, graph_id: `vs_LvpXgZDv2kAfgZRVO939b5R`, size_bytes: `0` } },
        });
        expect(await createVolumeSnapshot(`tok`, `app`, `vol_1`)).toEqual({ id: `vs_LvpXgZDv2kAfgZRVO939b5R` });
        flyAnswers({ id: `vs_9`, status: `waiting` });
        await expect(createVolumeSnapshot(`tok`, `app`, `vol_1`)).rejects.toThrow(/did not say which one/u);
    });
});

describe(`flyAuthorization`, () => {
    it.each([
        [`FlyV1 fm2_abc,fm2_def`, `FlyV1 fm2_abc,fm2_def`],
        [`fm2_abc,fm2_def`, `FlyV1 fm2_abc,fm2_def`],
        [` fm1r_abc `, `FlyV1 fm1r_abc`],
        [`legacy-personal-token`, `Bearer legacy-personal-token`],
    ])(`presents %j as %j`, (token, header) => {
        expect(flyAuthorization(token)).toBe(header);
    });

    // Fly's Prometheus refuses an org macaroon sent as Bearer (401 "something went wrong resolving organization").
    it(`is what the metrics client sends`, async () => {
        const seen: (string | null)[] = [];
        stubGlobal(`fetch`, async (_url: URL | string, init?: RequestInit) => {
            seen.push(new Headers(init?.headers).get(`authorization`));
            return Response.json({ status: `success`, data: { resultType: `vector`, result: [] } });
        });
        await queryMachineMetric({ metricsUrl: `https://api.fly.io/prometheus`, flyOrg: `intentic`, flyApiToken: `fm2_abc` }, `up`);
        expect(seen).toEqual([`FlyV1 fm2_abc`]);
    });
});

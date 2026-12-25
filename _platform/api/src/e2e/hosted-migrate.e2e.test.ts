import { randomUUID } from "node:crypto";
import { pollFor } from "@intentic/base/async";
import { FREE_TIER, type HostedShape, hostedTier, PAID_TIERS } from "@intentic/constants";
import { e2eTier } from "@intentic/testing/e2e";
import { FLY_VOLUME_LAYOUT, type FlyMachineConfig } from "@intentic/sandbox-run/fly";
import {
    createApp,
    createMachine,
    createVolume,
    createVolumeSnapshot,
    deleteApp,
    extendVolume,
    getMachineDetail,
    listVolumeSnapshots,
    startMachine,
    updateMachine,
} from "../sandbox/hosted/fly/fly.js";
import { MINUTE_MS } from "../durations.js";

/* THE ONE TEST THAT RESIZES A REAL MACHINE. Everything else about the resize engine is proved against a stand-in, and a
 * stand-in cannot say that Fly still finishes a snapshot, grows a disk in place, or keeps its bytes under a new guest.
 *
 * HOW THE SENTINEL IS WRITTEN AND READ WITHOUT A WAY INTO THE GUEST. A Fly machine's config can override its
 * entrypoint (`init.exec`) and its exit code is readable off the machine (`getMachineDetail`): one run writes the file,
 * a later run greps for it and the exit code is the answer. This proves the disk, not that the product came back up.
 *
 * It spends a real machine, volume and snapshot on a real org, so it is gated twice: the switch and the credential.
 * Everything it makes lives in one app, and the app is destroyed in `afterAll` whatever happened. */
const tier = e2eTier(`resizing a real Fly machine`, {
    enabledBy: `INTENTIC_E2E`,
    secrets: [`HOSTED_FLY_API_TOKEN`, `HOSTED_FLY_ORG`],
});

// A tiny public image with a shell: this suite never runs the sandbox, only touches its disk.
const PROBE_IMAGE = `docker.io/library/alpine:3.20`;
const SENTINEL = `${FLY_VOLUME_LAYOUT.workspace}/.intentic-migration-e2e`;
const REGION = `iad`;

// Hang bounds, not latency measurements: set far above the slow case, so a run that reaches either has stopped.
const PROBE_DEADLINE_MS = 3 * MINUTE_MS;
const SUITE_TIMEOUT_MS = 20 * MINUTE_MS;
const POLL_MS = 3_000;

describe.skipIf(!tier.runs)(tier.title, () => {
    const token = (): string => tier.secrets.HOSTED_FLY_API_TOKEN;
    const app = `intentic-e2e-mig-${randomUUID().slice(0, 8)}`;
    const sentinel = randomUUID();
    let volumeId = ``;
    let machineId = ``;

    // A machine of `shape` that runs one shell line on the volume and stops: an exit is the answer, so never retried.
    const probe = (shape: HostedShape, script: string): FlyMachineConfig => ({
        image: PROBE_IMAGE,
        guest: { cpu_kind: shape.cpuKind, cpus: shape.cpus, memory_mb: shape.memoryMb },
        env: {},
        mounts: [{ volume: volumeId, path: `/data` }],
        restart: { policy: `no` },
        auto_destroy: false,
        init: { exec: [`/bin/sh`, `-c`, script] },
    });

    const waitFor = async <T>(what: string, look: () => Promise<T | undefined>, deadlineMs: number): Promise<T> => {
        const found = await pollFor(look, { intervalMs: POLL_MS, until: Date.now() + deadlineMs });
        if (found.kind !== `found`) {
            throw new Error(`${what} within ${deadlineMs / MINUTE_MS} minutes`);
        }
        return found.value;
    };

    // Puts the script on the machine, starts it, and answers its exit code once Fly says it ended.
    const onVolume = async (shape: HostedShape, script: string): Promise<{ readonly exitCode: number | undefined }> => {
        await updateMachine(token(), app, machineId, probe(shape, script));
        return waitFor(
            `the probe machine never finished`,
            async () => {
                const { state, exitCode } = await getMachineDetail(token(), app, machineId);
                if (state === `stopped` || state === `failed`) {
                    return { exitCode };
                }
                if (state !== `replacing` && state !== `starting` && state !== `started`) {
                    await startMachine(token(), app, machineId).catch(() => undefined);
                }
                return undefined;
            },
            PROBE_DEADLINE_MS,
        );
    };

    beforeAll(async () => {
        await createApp(token(), tier.secrets.HOSTED_FLY_ORG, app);
        ({ volumeId } = await createVolume(token(), app, REGION, FREE_TIER.volumeGb, {
            compute: { cpuKind: FREE_TIER.cpuKind, cpus: FREE_TIER.cpus, memoryMb: FREE_TIER.memoryMb },
            snapshotRetention: 1,
        }));
        ({ machineId } = await createMachine(token(), app, {
            name: app,
            region: REGION,
            config: probe(FREE_TIER, `mkdir -p ${FLY_VOLUME_LAYOUT.workspace} && echo ${sentinel} > ${SENTINEL}`),
        }));
    }, SUITE_TIMEOUT_MS);

    afterAll(async () => {
        // Never conditional on what passed: a leaked volume bills forever and nobody is watching this org's console.
        await deleteApp(token(), app).catch(() => undefined);
    }, SUITE_TIMEOUT_MS);

    it(
        `finishes the snapshot, then keeps the disk's bytes under a grown volume and a bigger guest`,
        async () => {
            // The read channel first: it finds what the boot above wrote, and not what it did not.
            expect(await onVolume(FREE_TIER, `grep -q ${sentinel} ${SENTINEL}`)).toEqual({ exitCode: 0 });
            expect(await onVolume(FREE_TIER, `grep -q not-the-sentinel ${SENTINEL}`)).toEqual({ exitCode: 1 });

            const { id } = await createVolumeSnapshot(token(), app, volumeId);
            await waitFor(
                `Fly never finished the snapshot`,
                async () => (await listVolumeSnapshots(token(), app, volumeId)).find((one) => one.id === id && one.status === `created`),
                SUITE_TIMEOUT_MS / 2,
            );

            await extendVolume(token(), app, volumeId, FREE_TIER.volumeGb + 1);
            const bigger = hostedTier((PAID_TIERS[0] ?? FREE_TIER).id);
            expect(await onVolume(bigger, `grep -q ${sentinel} ${SENTINEL}`)).toEqual({ exitCode: 0 });
        },
        SUITE_TIMEOUT_MS,
    );
});

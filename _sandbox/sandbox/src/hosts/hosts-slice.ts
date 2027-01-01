import { access } from "node:fs/promises";
import { join } from "node:path";
import { SingleFlight } from "@intentic/base/async";
import type { Capability, DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { opusPcmDecoder } from "@intentic/speech/opus";
import { notOnGit } from "@intentic/sandbox-contract/schemas/git/backup";
import { type DeviceFacts, HOST_NATIVE_ENVIRONMENT, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import { DEFAULT_REMOTE_ICE_SERVERS } from "@intentic/sandbox-contract/schemas/remote-access";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import type { CompositionCore, Services } from "../composition.js";
import { opt } from "../opt.js";
import { burnsAt, syncPairConsumedDocument } from "../peers/enrollment.js";
import { createPeerHub } from "../peers/peer-hub.js";
import { whileHostsConnected } from "./connected/while-hosts.js";
import { filePeerStore } from "../peers/peer-store.js";
import { type RedeemCodes, redeemCodes } from "../peers/redeem-codes.js";
import { defineSlice } from "../seams/slice.js";
import { createRunGrants, type RunGrants } from "./device-door.js";
import { deviceReports, type SyncPairings, syncPairings } from "./enrollment/file-access.js";
import { fileStandingKeys, type StandingKeys } from "./enrollment/standing-keys.js";
import { createDeviceTunnels, type DeviceTunnels } from "./device-tunnels.js";
import { callTool } from "./device-reports.js";
import { createDeviceRuns, type DeviceRuns } from "./runs/device-runs.js";
import { createRunBuilds, type RunBuilds } from "./runs/run-builds.js";
import { HOST_PEER, type HostAnnounced, type HostClient, type HostHub, type HostStore } from "./host-peer.js";
import { hostDeviceReach, type HostDeviceReach, ownHostDevices, ownSlug } from "./self-host.js";
import { createRemoteAccess, type RemoteAccess } from "./remote/remote-access.js";
import { hubRemoteLink } from "./remote/remote-device.js";
import { fileRemoteKeys, RUN_DIR_REMOTE_KEYS, uplinkIdOf } from "./remote/remote-keys.js";
import { remotedControl, socketOf } from "./remote/remoted-control.js";
import { type AudioBroker, createAudioBroker } from "./audio/audio-broker.js";
import { remotedAudio } from "./audio/remoted-audio.js";
import { AUDIO_DIR, type AudioPulse, createAudioPulse, pulseSeams } from "./audio/pulse/audio-pulse.js";
import { createListeningSessions, type ListeningSessions } from "./audio/listening.js";
import { listeningFiles } from "./audio/listening-store.js";
import { createListener } from "@intentic/speech/listen";
import { type CameraParts, cameraParts } from "./camera/camera-parts.js";
import { phoneRemoteLink, remoteLinkByCard } from "../phones/phone-remote.js";
import { remotePhones } from "./android/phone-remote.js";
import { createPhoneLeases, type PhoneLeases } from "./android/phone-leases.js";
import { type ComputerAway, createComputerAway } from "./away/computer-away.js";
import { fileAwayStore } from "./away/away-store.js";
import { type BackupCare, createBackupCare, ownBackupsIn } from "./backup-care/backup-care.js";
import { fileBackupCareStore } from "./backup-care/backup-care-store.js";
import { tellBackupCare } from "./backup-care/tell-backup-care.js";
import { fileCiDiskStore } from "./ci-disk/ci-disk-store.js";
import { type CiDiskWatch, ciDiskBeats, createCiDiskWatch } from "./ci-disk/ci-disk-watch.js";
import { tellCiDisk } from "./ci-disk/tell-ci-disk.js";
import { fileGpuPause, type GpuPause } from "./gpu/gpu-pause.js";
import { fileUsageStore, type UsageStore } from "./os-usage/usage-store.js";
import { createStateCopy, type StateCopy } from "./sync/state-copy.js";
import { syncChangeFeed } from "./sync/sync-changes.js";
import { readText } from "../system/resources/cgroup.js";
import { tellComputerAway } from "./away/tell-away.js";
import { realTimer } from "./sensor-sessions.js";

// The owner's computers: the device door, its hub and reach, and desktop sync's pairings; their sound and,
// through CameraParts (`camera`, `watching`, `cameraSnapshots`), their cameras.
export interface HostsSlice extends CameraParts {
    // The user's own computers as a peer door: durable enrollment plus who is holding a socket right now.
    readonly hosts: HostStore;
    readonly hostHub: HostHub;
    // Which of those computers went away and stayed away, told to the owner once and cleared on return (away/).
    readonly computersAway: ComputerAway;
    // Which of them host CI runners on a disk nothing keeps, told to the owner while there is still room (ci-disk/).
    readonly ciDisks: CiDiskWatch;
    // Whether this sandbox's backups on the computer that runs it can be relied on, told to the owner when not (backup-care/).
    readonly backupCare: BackupCare;
    // What used those of them on Intentic OS that hand it over, kept for agents to ask about (os-usage/).
    readonly osUsage: UsageStore;
    // When the computers syncing /work may copy this sandbox's own state too, where a person turned that on (sync/state-copy.ts).
    readonly stateCopy: StateCopy;
    // Whose turn it is at each Android phone attached to them (android/phone-leases.ts); a turn's end gives its phones back.
    readonly phoneLeases: PhoneLeases;
    // Why GPU work here is paused after a GPU reset on the computer running this sandbox (gpu/gpu-pause.ts).
    readonly gpuPause: GpuPause;
    // Which of those computers a turn may act on, and which one runs this sandbox: composed here rather than reached
    // for, so a turn's prompt says "run it there" without the agent importing the hosts subsystem.
    readonly hostReach: (granted: readonly Capability[]) => Promise<HostDeviceReach | undefined>;
    // The pairings that grant this sandbox's files; what redeeming one leaves is on the install's record, in `hosts`.
    readonly syncPairings: SyncPairings;
    // The short codes a copy-paste command carries instead of a token (peers/redeem-codes.ts).
    readonly redeemCodes: RedeemCodes;
    // What a computer connects with again after its system was installed anew (enrollment/standing-keys.ts).
    readonly standingKeys: StandingKeys;
    // A device's own loopback ports, reached from the sandbox (`devices reach`, device-tunnels.ts).
    readonly deviceTunnels: DeviceTunnels;
    // What lets a run the owner started from the editor act on its one computer (device-door.ts).
    readonly runGrants: RunGrants;
    // The programs a device run left running on a computer: their state, output and Stop (device-runs.ts).
    readonly deviceRuns: DeviceRuns;
    // A run's build holding lands into the repository it compiles, and the lands since a run was built (run-builds.ts).
    readonly runBuilds: RunBuilds;
    // A person's remote screen and terminals on these computers, served by each one's remoted (remote/remote-access.ts),
    // and the screens of the owner's phones, served by the app on each (phones/phone-remote.ts).
    readonly remoteAccess: RemoteAccess;
    // The sandbox hearing these computers' sound, served by the same remoted (audio/audio-broker.ts): `sources()`,
    // `open()`, `subscribe()`, for host-audio, the PulseAudio sources and the listening sessions.
    readonly audio: AudioBroker;
    // Those sources as PulseAudio sources any program here records from, while one is granted (audio/pulse/audio-pulse.ts);
    // started at boot.
    readonly audioPulse: AudioPulse;
    // Those sources transcribed for agents and the editor (audio/listening.ts): start, stop, read, and the boot's
    // `recover` of a session a previous daemon left running.
    readonly listening: ListeningSessions;
}

type WatchCore = Pick<CompositionCore, "logger" | "whole"> & { readonly config: Pick<CompositionCore["config"], "historyRoot"> };

const ciDiskWatch = ({ config: { historyRoot }, logger, whole }: WatchCore): CiDiskWatch =>
    createCiDiskWatch({
        store: fileCiDiskStore(historyRoot),
        tell: (notice) => tellCiDisk(whole().pushSender, notice, Date.now()),
        beats: () => ciDiskBeats(whole().hostHub),
        enrolled: (id) => whole().hosts.enrolled(id),
        changed: () => publishRuntimeChange(HOST_PEER.hub.domain),
        logger,
        now: Date.now,
    });

// A repository git cannot read right now is no answer: a copy is then asked for as if git had none.
const missingFromGit = async ({ backup, logger }: Pick<Services, "backup" | "logger">): Promise<readonly string[] | undefined> => {
    try {
        return notOnGit(await backup.status());
    } catch (err) {
        logger.warn({ err }, "backup care: could not read what git has of this sandbox");
        return undefined;
    }
};

const backupCare = ({ config: { historyRoot }, logger, whole }: WatchCore): BackupCare =>
    createBackupCare({
        store: fileBackupCareStore(historyRoot),
        tell: (notice) => tellBackupCare(whole().pushSender, notice, Date.now()),
        own: async () => {
            const own = ownBackupsIn(await ownHostDevices(whole()), ownSlug(whole()));
            return own === undefined ? undefined : { ...own, ...opt("notOnGit", await missingFromGit(whole())) };
        },
        changed: () => publishRuntimeChange(HOST_PEER.hub.domain),
        logger,
        now: Date.now,
    });

const stateCopy = ({ logger, whole }: Pick<CompositionCore, "logger" | "whole">): StateCopy =>
    createStateCopy({
        load: () => whole().sandboxSettings.load(),
        reports: () => deviceReports(whole()),
        read: readText,
        say: syncChangeFeed.stateCopy,
        changed: () => publishRuntimeChange("sync"),
        warn: (error) => logger.warn({ err: error }, "state copy: the disk could not be judged; the next look tries again"),
        now: Date.now,
    });

export const hostsSlice = defineSlice<HostsSlice>({
    build: ({ config: { historyRoot, workspaceRoot }, logger, peerTools, whole }: Pick<CompositionCore, "config" | "logger" | "peerTools" | "whole">) => {
        const readCards = new SingleFlight<string, readonly Capability[]>();
        const cards = (): Promise<readonly Capability[]> => readCards.run("list", () => whole().capabilities.list());
        const link = hubRemoteLink(() => whole().hostHub, cards);
        const phoneLink = phoneRemoteLink({ hub: () => whole().phoneHub, wake: () => whole().phoneWake, cards });
        return {
            hosts: filePeerStore(historyRoot, HOST_PEER.store),
            // Reads only readings already held (hosts/self-host.ts), so composing a turn never waits on a laptop.
            hostReach: (granted) => hostDeviceReach(whole(), granted),
            gpuPause: fileGpuPause(historyRoot),
            // The computer a phone is attached to keeps whose turn it is between sandboxes (android/phone-remote.ts).
            phoneLeases: createPhoneLeases({
                now: Date.now,
                timer: realTimer,
                remote: remotePhones(
                    () => whole().hostHub,
                    (machine, coordinated) => {
                        if (coordinated) {
                            logger.info({ machine }, "Phone leases are coordinated across sandboxes again.");
                        } else {
                            logger.warn({ machine }, "Phone leases are local to this sandbox. Another sandbox may be using the same phone.");
                        }
                    },
                ),
            }),
            hostHub: createPeerHub<HostClient, HostAnnounced, DeviceFacts, DeviceScopes>(HOST_PEER.hub, logger, peerTools),
            computersAway: createComputerAway({
                store: fileAwayStore(historyRoot),
                tell: (notice) => tellComputerAway(whole().pushSender, notice, Date.now()),
                // A computer's own side, named after its card: a distro asleep beside a live Windows is no absence.
                tracks: (id) => parseHostConnection(id).environment === HOST_NATIVE_ENVIRONMENT,
                online: (id) => whole().hostHub.online(id),
                enrolled: (id) => whole().hosts.enrolled(id),
                changed: () => publishRuntimeChange(HOST_PEER.hub.domain),
                logger,
                now: Date.now,
            }),
            ciDisks: ciDiskWatch({ config: { historyRoot }, logger, whole }),
            backupCare: backupCare({ config: { historyRoot }, logger, whole }),
            osUsage: fileUsageStore(historyRoot),
            stateCopy: stateCopy({ logger, whole }),
            syncPairings: syncPairings(burnsAt(syncPairConsumedDocument, historyRoot)),
            redeemCodes: redeemCodes(),
            standingKeys: fileStandingKeys(historyRoot),
            deviceTunnels: createDeviceTunnels({ hub: () => whole().hostHub, logger }),
            runGrants: createRunGrants(),
            runBuilds: createRunBuilds(),
            remoteAccess: createRemoteAccess({
                link: remoteLinkByCard(cards, link, phoneLink),
                // On the history volume, so a computer's remoted is let back in after a container restart (remote-keys.ts).
                keys: fileRemoteKeys(join(historyRoot, "remote-keys"), { movedFrom: RUN_DIR_REMOTE_KEYS }),
                control: (uplinkId) => remotedControl(socketOf(uplinkId)),
                iceServers: async () => DEFAULT_REMOTE_ICE_SERVERS,
                audit: (event) => whole().audit.record(event),
                logger,
            }),
            deviceRuns: createDeviceRuns({
                call: (device, tool, args, timeoutMs) => callTool(whole(), device, tool, { ...args }, AbortSignal.timeout(timeoutMs)),
                tunnels: () => whole().deviceTunnels,
                logger,
                link: (device) => whole().hostHub.client(device),
                landsSince: (repo, since) => whole().runBuilds.landsSince(repo, since),
            }),
            audio: createAudioBroker({
                // The hub's connections and the device cards, so a computer never connected still lists, saying why.
                devices: async () => [...whole().hostHub.known(), ...(await cards()).filter((card) => card.kind === "device").map((card) => card.id)],
                refusal: (device) => link.audioRefusal(device),
                cardHears: (device) => link.cardHears(device),
                // remoted is asked only while its uplink is up (netd serves the socket only then): listing never wakes a laptop.
                listed: async (device) => {
                    const socket = socketOf(uplinkIdOf(device));
                    const up = await access(socket).then(
                        () => true,
                        () => false,
                    );
                    return up ? await remotedAudio(socket).sources() : undefined;
                },
                hold: (device) => whole().remoteAccess.holdAudio(device),
                remoted: (uplinkId) => remotedAudio(socketOf(uplinkId)),
                decoder: opusPcmDecoder,
                audit: (event) => whole().audit.record(event),
                logger,
            }),
            audioPulse: createAudioPulse({
                broker: {
                    sources: (options) => whole().audio.sources(options),
                    open: (ref, options) => whole().audio.open(ref, options),
                    usePulse: (sourceOf) => whole().audio.usePulse(sourceOf),
                },
                seams: pulseSeams(),
                dir: AUDIO_DIR,
                logger,
                whileHosts: (start) => whileHostsConnected(() => whole().hostHub.connected(), start),
            }),
            listening: createListeningSessions({
                broker: {
                    open: (ref, options) => whole().audio.open(ref, options),
                    streams: () => whole().audio.streams(),
                    subscribe: (listener) => whole().audio.subscribe(listener),
                },
                // Transcription runs in the speech process at background priority, so dictation goes first.
                listener: (options) => createListener(whole().speech, options),
                settings: async () => (await whole().sandboxSettings.get()).audio,
                files: listeningFiles(workspaceRoot),
                audit: (event) => whole().audit.record(event),
                logger,
            }),
            ...cameraParts({
                workspaceRoot,
                known: () => whole().hostHub.known(),
                factsOf: (device) => whole().hostHub.state(device).facts,
                cards,
                refusal: (device) => link.cameraRefusal?.(device),
                hold: (device) => whole().remoteAccess.holdCamera(device),
                broker: () => whole().camera,
                audit: (event) => whole().audit.record(event),
                logger,
            }),
        };
    },
});

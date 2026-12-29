import { refuse } from "@intentic/contract-serve";
import { removeDemoBlock } from "../../fixture/sandbox";
import type { Doors } from "../doors";
import { abandonArrival, addProviderKeys, applyArrival, arrivalHosts, planFromHost, providerKeys } from "./arrivals";
import { bundleExports, bundleTicket, removeBundle, startBundle } from "./bundles";
import { definitionNow, publishWorkspace, workspaceRemote } from "./definition";
import { enginesView, revertEngine, setEngineChannel, updateEngine } from "./engines";
import {
    approveProposal,
    cancelDevSwapWhenIdle,
    cancelRebuildWhenIdle,
    decideRuntimeInstall,
    devSwapWhenIdle,
    environmentContentsNow,
    environmentNow,
    hardwareNow,
    rebuildWhenIdle,
    rejectProposal,
    setHardware,
} from "./environment";
import {
    forgetRunner,
    labelRunner,
    pairPhone,
    phonesList,
    registerPhoneWake,
    revokeSyncMachine,
    runnersList,
    syncPairing,
    syncRunnerDefinition,
    syncStatus,
    unpairPhone,
} from "./peers";
import { joinedHosts, pairHost, removeHost } from "./pairedComputers";
import { claimWake, prepareSpeech, removeSpeechModel, speechModels, speechStatus, voicesView } from "../speech/speech";

// The sandbox's own machine as the editor drives it: its engines, its environment's image, bundles, arrivals, its
// definition, speech, and the machines paired with it, each group over the module that keeps its state. What takes or
// answers bytes is machine.routes.ts's.

// Every engine and environment write answers the view after it, as the daemon's do.
export const enginesDoors = {
    view: () => enginesView(),
    update: ({ id, version, floor }) => updateEngine(id, version, floor),
    revert: ({ id }) => revertEngine(id),
    setChannel: ({ id, kind, version }) => setEngineChannel(id, kind, version),
} satisfies Doors<`engines`>;

export const environmentDoors = {
    view: () => environmentNow(),
    contents: () => environmentContentsNow(),
    approve: ({ hash }) => approveProposal(hash),
    reject: () => rejectProposal(),
    decideRuntimeInstall: (decision) => decideRuntimeInstall(decision),
    // Taking a tool out answers as the daemon does, with the environment it leaves; remembered for the tab.
    remove: ({ block }) => (removeDemoBlock(block) ? environmentNow() : refuse(`nothing by that name is in the environment or waiting to join it`, 404)),
    rebuildWhenIdle: ({ host, hash, live }) => rebuildWhenIdle(host, hash, live === true),
    cancelRebuildWhenIdle: () => cancelRebuildWhenIdle(),
    devSwapWhenIdle: ({ host }) => devSwapWhenIdle(host),
    cancelDevSwapWhenIdle: () => cancelDevSwapWhenIdle(),
    hardware: () => ({ hardware: hardwareNow() }),
    setHardware: (needs) => setHardware(needs),
} satisfies Doors<`environment`>;

// Moving out and moving in: exports that pack while the list watches, sandbox.toml derived from what is here, and a plan
// held under its token until it is applied or put away.
export const bundlesDoors = {
    list: () => ({ exports: bundleExports() }),
    start: ({ query }) => startBundle(query.secrets === `1`),
    remove: ({ query }) => removeBundle(query.name),
    ticket: ({ query }) => bundleTicket(query.name),
} satisfies Doors<`bundles`>;

export const definitionDoors = {
    view: () => definitionNow(),
    workspace: () => workspaceRemote(),
    publishWorkspace: (input) => publishWorkspace(input),
} satisfies Doors<`definition`>;

export const arrivalsDoors = {
    hosts: () => ({ hosts: arrivalHosts() }),
    scan: ({ host }) => planFromHost(host),
    apply: ({ token, items, includeSecrets }) => applyArrival(token, items, includeSecrets),
    keys: () => ({ keys: providerKeys() }),
    applyKeys: ({ ids }) => addProviderKeys(ids),
    abandon: () => abandonArrival(),
} satisfies Doors<`arrivals`>;

// The model that hears dictation, the voices that answer, and a wake word claimed by one device.
export const speechDoors = {
    status: ({ lang }) => speechStatus(lang),
    prepare: ({ query }) => prepareSpeech(query.lang),
    voices: () => voicesView(),
    models: () => speechModels(),
    removeModel: ({ model }) => removeSpeechModel(model),
    claimWake: ({ device, holdMs }) => claimWake(device, holdMs),
} satisfies Doors<`speech`>;

// The machines on this sandbox's other doors (peers.ts). The computers a visitor added (pairedComputers.ts), and the
// browsers connected through the extension: the Browsers view asks for those, and the demo pairs none.
export const peersDoors = {
    hosts: () => ({ hosts: joinedHosts() }),
    pairHost: ({ query }) => pairHost(query.id),
    removeHost: ({ id }) => removeHost(id),
    browsers: () => ({ browsers: [] }),
    passDownload: ({ upload }) => ({ pass: `demo-pass-${upload}`, expiresAt: Date.now() + 3_600_000 }),
    phones: () => ({ phones: phonesList() }),
    // A pairing for the phone card's QR code; the recording's Pixel scans it a few seconds later.
    pairPhone: ({ query }) => pairPhone(query.id),
    removePhone: ({ id }) => unpairPhone(id),
    wakePhone: ({ id }) => registerPhoneWake(id),
    runners: () => ({ runners: runnersList() }),
    removeRunner: ({ id }) => forgetRunner(id),
    syncRunnerDefinition: ({ id }) => syncRunnerDefinition(id),
    labelRunner: ({ id, label }) => labelRunner(id, label),
} satisfies Doors<`peers`>;

export const desktopSyncDoors = {
    status: () => syncStatus(),
    pair: ({ query }) => syncPairing(query.mode === `mirror`),
    revoke: ({ machine }) => revokeSyncMachine(machine),
} satisfies Doors<`desktopSync`>;

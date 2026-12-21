// THE NEXT UPDATE'S DOWNLOAD, ASKED FOR BY THE SESSION. The update card used to ask from its own watch: nothing was asked
// until somebody opened it, and every window showing it asked again. The ask is now a runner's, made once an update is
// on offer whether or not a card is mounted: only to the machine that runs this sandbox, only when its agent says it
// downloads unattended, at most once per release per half hour across the browser's windows, and silently.
import "@intentic/testing/dom";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { effectScope, type EffectScope, nextTick, ref } from "vue";
import { listedDevice } from "../../../../../testing/listedDevice";
import { inSetup } from "../../../../../testing/inSetup";
import { forgetOperations } from "../../../../../workbench/operations/operations";
import { type DownloadSeams, followDownloadWanted, useBackgroundDownload } from "./backgroundDownload";
import { type DownloadWanted, START_AGAIN_MS } from "./updateDownload";

// The machine that runs `demo`, connected and online, and what its agent says it can do.
const rog = (features: string[]): Device =>
    listedDevice({
        key: `rog`,
        label: `rog`,
        hostId: `host-rog`,
        online: true,
        sandboxes: [{ slug: `demo`, container: `intentic-sandbox-demo`, running: true, image: `ghcr.io/intentic/sandbox:stable` }],
        facts: { os: `linux`, arch: `x64`, shell: `bash`, home: `/home/ada`, roots: [`/home/ada`], features },
    });

const WANTED: DownloadWanted = { slug: `demo`, version: `1.54.0` };
const wanted = ref<DownloadWanted | undefined>(WANTED);
const devices = ref<Device[]>([]);
const sent: { hostId: string; slug: string }[] = [];
let rereads = 0;
// The machine's answer, held until the test lets it go.
let answer: ((failure?: Error) => void) | undefined;
const seams: DownloadSeams = {
    wanted: () => wanted.value,
    devices: () => devices.value,
    prepare: (hostId, slug) => {
        sent.push({ hostId, slug });
        return new Promise<void>((resolve, reject) => {
            answer = (failure) => (failure === undefined ? resolve() : reject(failure));
        });
    },
    reread: () => {
        rereads += 1;
    },
};

// A session's runner, as editorRunners starts one in each window's own scope.
const scopes: EffectScope[] = [];
const runner = (): void => {
    const scope = effectScope(true);
    scope.run(() => followDownloadWanted(seams));
    scopes.push(scope);
};

const settle = async (): Promise<void> => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
};

afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
    forgetOperations();
    devices.value = [];
    wanted.value = WANTED;
    sent.length = 0;
    rereads = 0;
    answer = undefined;
    localStorage.clear();
});

it(`asks the machine that runs this sandbox with no card on screen, holds the card's "starting" meanwhile, and re-reads when it answers`, async () => {
    devices.value = [rog([`set-shape`, `background-prepare`])];
    runner();
    await settle();
    expect(sent).toEqual([{ hostId: `host-rog`, slug: `demo` }]);
    // A card opened while the ask is out draws it starting.
    const card = inSetup(() => useBackgroundDownload(() => `demo`));
    expect(card.result.starting.value).toBe(true);
    answer?.();
    await settle();
    expect(card.result.starting.value).toBe(false);
    expect(rereads).toBe(1);
    card.stop();
});

it(`asks once for two windows' runners, and not again from a reload within the half hour`, async () => {
    devices.value = [rog([`background-prepare`])];
    runner();
    runner();
    await settle();
    expect(sent).toHaveLength(1);
    answer?.();
    await settle();
    // Each window's runner again, as a reload starts it: the stamp is the browser's, so neither asks.
    runner();
    runner();
    await settle();
    expect(sent).toHaveLength(1);
    // Half an hour on, the same release is asked for again; a newer one is its own ask at once.
    localStorage.setItem(`intentic.update.download-asked.demo`, `1.54.0 ${Date.now() - START_AGAIN_MS}`);
    runner();
    await settle();
    expect(sent).toHaveLength(2);
    answer?.();
    await settle();
    wanted.value = { slug: `demo`, version: `1.55.0` };
    await settle();
    expect(sent).toHaveLength(3);
});

it(`never asks an agent that does not say it can, or a machine that is not the one running this sandbox`, async () => {
    devices.value = [rog([`set-shape`])];
    runner();
    await settle();
    devices.value = [{ ...rog([`background-prepare`]), sandboxes: [{ slug: `other`, container: `intentic-sandbox-other`, running: true, image: `ghcr.io/intentic/sandbox:stable` }] }];
    await settle();
    devices.value = [{ ...rog([`background-prepare`]), online: false }];
    await settle();
    expect(sent).toEqual([]);
});

it(`asks only while the download is wanted, and says nothing when the machine refuses`, async () => {
    wanted.value = undefined;
    devices.value = [rog([`background-prepare`])];
    runner();
    await settle();
    expect(sent).toEqual([]);
    wanted.value = WANTED;
    await settle();
    expect(sent).toHaveLength(1);
    answer?.(new Error(`The agent on "host-rog" is too old to download an update in the background.`));
    await settle();
    expect(rereads).toBe(1);
    const card = inSetup(() => useBackgroundDownload(() => `demo`));
    expect(card.result.starting.value).toBe(false);
    card.stop();
});

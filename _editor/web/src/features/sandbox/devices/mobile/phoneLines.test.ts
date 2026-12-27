import type { AudioSource } from "@intentic/sandbox-contract/schemas/audio";
import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { machineRows, machineVerdict } from "../../../../models/sandbox/devices/deviceRows";
import { listedDevice } from "../../../../testing/listedDevice";
import { boardNews } from "../board/computerLine";
import { type Errand, mapLayout } from "../map/machineMap";
import { boardShelves, firstFew, phoneErrands, phoneSandboxes, phoneSound, SANDBOXES_SHOWN } from "./phoneLines";

const NOW = Date.parse(`2026-12-27T12:00:00Z`);
const HOUR = 60 * 60_000;

const container = (slug: string): DeviceSandbox => ({ slug, container: `intentic-sandbox-${slug}`, running: true, image: `img:${slug}` });

const computer = (key: string, over: Partial<Device> = {}): Device => ({ key, label: key, hostId: key, online: true, platform: `linux`, sandboxes: [], ...over });

const machines = (...devices: Device[]) => machineRows(devices.map(listedDevice), undefined, NOW);

// A computer whose sandbox's files are stuck, which is what turns it amber; or one whose agent has stopped as well.
const wanting = (key: string, running = true): Device =>
    computer(key, {
        sync: { machine: key, mode: `sync`, seenAt: NOW },
        sandboxes: [container(`work`)],
        report: {
            hostname: key,
            os: `linux`,
            pairings: [{ sandboxId: `work`, mode: `sync`, localDir: `/home/ada/work`, mutagenStatus: `watching`, conflicts: 2 }],
            ports: [],
            agent: { running, installed: `1.183.0` },
            capturedAt: NOW,
        },
    });

const errand = (key: string, tone: Errand[`tone`]): Errand => ({ key, tone, text: key, who: undefined, part: { kind: `remote` } });

describe(`the board on a phone`, () => {
    it(`puts what wants a hand first, and what does not answer on a shelf of its own, last heard first`, () => {
        const { up, away } = boardShelves(
            machines(
                computer(`calm`),
                computer(`old`, { online: false, gap: `offline`, lastSeen: NOW - 72 * HOUR }),
                wanting(`rog`),
                computer(`fresh`, { online: false, gap: `offline`, lastSeen: NOW - HOUR }),
            ),
            NOW,
        );
        expect(up.map((machine) => machine.key)).toEqual([`rog`, `calm`]);
        expect(away.map((machine) => machine.key)).toEqual([`fresh`, `old`]);
    });

    it(`says the first thing a computer wants, naming the sandbox it is about, and nothing for a calm one`, () => {
        const [calm, wants] = machines(computer(`calm`), wanting(`rog`));
        expect(boardNews(wants!, NOW)).toMatchObject({ about: `work`, more: 0 });
        expect(boardNews(calm!, NOW)).toBeUndefined();
    });

    it(`says which side of a computer went, when that alone turns it amber`, () => {
        const pc = (key: string, over: Partial<Device>): Device => computer(key, { machineId: `pc`, ...over });
        const [half] = machines(
            pc(`rog`, { platform: `windows`, online: false, gap: `offline`, lastSeen: NOW - HOUR }),
            pc(`rog::wsl:archlinux`, { label: `rog`, hostId: `rog::wsl:archlinux`, facts: { hostname: `rog`, os: `Arch Linux`, arch: `x64`, shell: `zsh`, wsl: { distro: `archlinux` } } as never }),
        );
        expect(machineVerdict(half!, NOW).status).toBe(`attention`);
        expect(boardNews(half!, NOW)).toMatchObject({ about: `Windows`, text: `offline`, more: 0 });
    });
});

describe(`a computer's own screen`, () => {
    it(`leaves upkeep out while the computer answers, and says how to get it back while it is away`, () => {
        const [machine] = machines(computer(`rog`));
        const errands = [errand(`stuck`, `warning`), errand(`links`, `info`)];
        expect(phoneErrands(errands, machine!, NOW, false).map(({ key }) => key)).toEqual([`stuck`]);
        expect(phoneErrands(errands, machine!, NOW, true).map(({ key }) => key)).toEqual([`stuck`, `links`]);
    });

    it(`asks for whatever turned the board's dot amber, a stopped agent among it`, () => {
        const [machine] = machines(wanting(`rog`, false));
        const news = boardNews(machine!, NOW);
        const [first] = phoneErrands([], machine!, NOW, false);
        expect(first).toMatchObject({ text: news?.text, tone: `warning`, part: { kind: `side`, key: `rog` } });
    });

    it(`folds a list only where that hides more than one row`, () => {
        expect(firstFew([1, 2, 3, 4], 3)).toEqual([1, 2, 3, 4]);
        expect(firstFew([1, 2, 3, 4, 5], 3)).toEqual([1, 2, 3]);
    });

    it(`lists the first few sandboxes it runs and keeps the rest behind more`, () => {
        const slugs = Array.from({ length: SANDBOXES_SHOWN + 2 }, (_unused, at) => `box-${at}`);
        const [machine] = machines(computer(`rog`, { sandboxes: slugs.map(container) }));
        const { shown, more } = phoneSandboxes(mapLayout(machine!.groups, slugs.map(container), []));
        expect(shown).toHaveLength(SANDBOXES_SHOWN);
        expect(more).toHaveLength(2);
    });
});

describe(`a computer's sound`, () => {
    const source = (id: string, over: Partial<AudioSource> = {}): AudioSource => ({
        ref: `rog:${id}`,
        device: `rog`,
        source: id as AudioSource[`source`],
        kind: id.startsWith(`mic`) ? `mic` : `output`,
        label: id,
        available: true,
        granted: true,
        live: false,
        readers: 0,
        ...over,
    });
    const quiet = (): boolean => false;

    it(`says a kind it may not hear once, however many microphones there are`, () => {
        const sources = [source(`output`), source(`mic`, { granted: false }), source(`mic:usb`, { granted: false }), source(`mic:webcam`, { granted: false })];
        const { shown, off } = phoneSound(sources, quiet);
        expect(shown.map(({ ref }) => ref)).toEqual([`rog:output`]);
        expect(off).toEqual([`mic`]);
    });

    it(`lists the default output once, unless its named line is the one being heard`, () => {
        const sources = [source(`output`), source(`output:speakers`, { isDefault: true }), source(`output:hdmi`)];
        expect(phoneSound(sources, quiet).shown.map(({ ref }) => ref)).toEqual([`rog:output`, `rog:output:hdmi`]);
        expect(phoneSound(sources, (ref) => ref === `rog:output:speakers`).shown[0]?.ref).toBe(`rog:output:speakers`);
    });
});

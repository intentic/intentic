import { cardOrder, type DeviceSandboxGroup, filesLine, folderHold, idleHere } from "@intentic/ui/device";

// A sandbox card's closed face (_editor/ui/src/components/sandbox/deviceDetail.ts): where it stands in a word, the
// Files and Ports lines in plain words with each warning on the line it is about, and the order a machine's list is
// read in, with the leftovers of sandboxes that live elsewhere set apart.

const running = (sandboxId: string, extra: Partial<DeviceSandboxGroup> = {}): DeviceSandboxGroup => ({
    sandboxId,
    title: sandboxId,
    sandbox: { slug: sandboxId, running: true, image: `img` },
    ports: [],
    ...extra,
});

const elsewhere = (sandboxId: string, folder: DeviceSandboxGroup[`folder`], ports: DeviceSandboxGroup[`ports`] = []): DeviceSandboxGroup => ({
    sandboxId,
    title: sandboxId,
    folder,
    ports,
});

// The two holds the device puts on itself: a drive nearly full (a pause the owner ends by freeing room, so a warning, not
// the quiet word a chosen pause wears) and repos whose git history stopped following while their files still sync.
// fair-moth (2026-10-19): a sync the machine holds for a swap showed Resume, which the owner pressed after every rebuild.
// Resume is the owner's to press only for their own pause; what the machine holds by itself says why and ends by itself.
it(`offers Resume only for the owner's own pause, and says why the machine holds the rest`, () => {
    const folder = { sandboxId: `a`, mode: `sync` as const, localDir: `/home/ada/a`, mutagenStatus: `watching`, paused: true };
    expect(folderHold({ ...folder, heldBy: [`owner`, `swap`] })).toMatchObject({ word: `paused`, resumable: true });
    // (2026-10-25) The word names the hold: a bare quiet "held" beside the path was read as sync running through a swap.
    expect(folderHold({ ...folder, heldBy: [`swap`] })).toMatchObject({
        word: `sync held while it updates`,
        resumable: false,
        hint: expect.stringContaining(`updated or rebuilt`),
    });
    expect(folderHold({ ...folder, heldBy: [`unreachable`] })?.hint).toContain(`has not answered for an hour`);
    expect(folderHold({ ...folder, heldBy: [`a-reason-from-a-newer-agent`] })).toMatchObject({ word: `sync held`, resumable: false });
    expect(filesLine(running(`a`, { folder: { ...folder, heldBy: [`gone`] } })).map((part) => part.text)).toEqual([
        `/home/ada/a`,
        `sync held: sandbox gone`,
    ]);
    // An agent older than `heldBy` only says Mutagen has it paused: a pause a person may lift, as before.
    expect(folderHold(folder)).toMatchObject({ word: `paused`, resumable: true });
    expect(folderHold({ ...folder, paused: false })).toBeUndefined();
    // (2026-10-21) One that says nothing holds it is a session Mutagen has not resumed yet: no pause, and no Resume.
    expect(folderHold({ ...folder, heldBy: [] })).toBeUndefined();
    expect(filesLine(running(`a`, { folder: { ...folder, heldBy: [] } })).map((part) => part.text)).toEqual([`/home/ada/a`]);
});

// The rog case: six folders of sandboxes that run elsewhere, or no longer do, all paused. A laptop syncing a hosted
// sandbox is the other case, and its row is the point of the page, so it stays a card.
it(`sets apart only the leftovers that do nothing here`, () => {
    const paused = elsewhere(`gone`, { sandboxId: `gone`, mode: `sync`, localDir: `/home/ada/gone`, paused: true, mutagenStatus: `watching` });
    const sessionless = elsewhere(`stale`, { sandboxId: `stale`, mode: `sync`, localDir: `/home/ada/stale` });
    const live = elsewhere(`hosted`, { sandboxId: `hosted`, mode: `sync`, localDir: `/home/ada/hosted`, mutagenStatus: `watching` });
    const portsOnly = elsewhere(`ports`, { sandboxId: `ports`, mode: `mirror` }, [{ port: 3000, sandboxId: `ports`, state: `mirrored` }]);
    const conflicted = elsewhere(`stuck`, { sandboxId: `stuck`, mode: `sync`, localDir: `/home/ada/stuck`, paused: true, conflicts: 2 });
    expect([paused, sessionless, live, portsOnly, conflicted].map(idleHere)).toEqual([true, true, false, false, false]);
    expect(idleHere(running(`here`))).toBe(false);
});

it(`reads the list as the caller's own sandbox, what runs, what is stopped, what syncs from elsewhere, then the idle`, () => {
    const stopped: DeviceSandboxGroup = {
        sandboxId: `stopped`,
        title: `stopped`,
        sandbox: { slug: `stopped`, running: false, image: `img` },
        ports: [],
    };
    const live = elsewhere(`hosted`, { sandboxId: `hosted`, mode: `sync`, localDir: `/home/ada/hosted`, mutagenStatus: `watching` });
    const gone = elsewhere(`gone`, { sandboxId: `gone`, mode: `sync`, localDir: `/home/ada/gone`, paused: true });
    const bands = cardOrder([gone, live, stopped, running(`one`), running(`mine`)], [`mine`]);
    expect(bands.active.map((group) => group.sandboxId)).toEqual([`mine`, `one`, `stopped`, `hosted`]);
    expect(bands.idle.map((group) => group.sandboxId)).toEqual([`gone`]);
});

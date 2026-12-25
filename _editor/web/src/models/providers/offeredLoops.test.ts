// Which loops a chat may put a provider on. The daemon's listing is the whole answer where it gives one: an editor
// offering a loop the daemon behind it does not run would have a turn refused or quietly run on the default.
import { advertisedLoops, harnessOfLoop, offeredHarness, offeredLoops, selectedLoop } from "./offeredLoops";

afterEach(() => {
    advertisedLoops.value = undefined;
});

const listed = (loops: Record<string, readonly string[]> | undefined, provider: string): readonly string[] => {
    advertisedLoops.value = loops;
    return offeredLoops(provider);
};

// An older daemon says nothing, and every one of them ran a provider natively and through Claude Code only.
it.each([
    [`codex`, [`codex`, `claude-code`]],
    [`grok`, [`opencode`, `claude-code`]],
    [`claude`, [`claude-code`]],
    [`cursor`, [`vendor`]],
    [`endpoint/local`, [`claude-code`]],
])(`keeps %s to its default loop and Claude Code for a daemon from before the field`, (provider, loops) => {
    expect(listed(undefined, provider)).toEqual(loops);
});

it.each([
    [`exactly what the daemon advertised, its default first`, { codex: [`codex`, `opencode`] }, `codex`, [`codex`, `opencode`]],
    // A newer daemon's loop has no name in this build; offering it would be a chip labelled with a raw string.
    [`no value this build does not know, nor native`, { grok: [`opencode`, `hermes`, `native`, `claude-code`, `claude-code`] }, `grok`, [`opencode`, `claude-code`]],
    [`the provider's own default where nothing was listed for it`, { codex: [`codex`] }, `grok`, [`opencode`]],
    // An unknown default still runs as `native` there, so the default chip stands for it.
    [`the default chip for a default this build does not know`, { grok: [`hermes`, `claude-code`] }, `grok`, [`opencode`, `claude-code`]],
])(`offers %s`, (_case, loops, provider, offered) => {
    expect(listed(loops, provider)).toEqual(offered);
});

describe(`the harness a chip stands for`, () => {
    const offered = [`codex`, `claude-code`] as const;

    it(`lights the default for native, for the default named outright, and for a loop no longer offered`, () => {
        expect(selectedLoop(offered, `native`)).toBe(`codex`);
        expect(selectedLoop(offered, `codex`)).toBe(`codex`);
        expect(selectedLoop(offered, `opencode`)).toBe(`codex`);
        expect(selectedLoop(offered, `claude-code`)).toBe(`claude-code`);
    });

    // An older daemon refuses a harness it has no enum value for, and `native` is the canonical spelling anyway.
    it(`stores native for the default loop's chip, and the loop's own name for any other`, () => {
        expect(harnessOfLoop(offered, `codex`)).toBe(`native`);
        expect(harnessOfLoop(offered, `claude-code`)).toBe(`claude-code`);
    });

    it(`reads a remembered loop that is no longer offered as native`, () => {
        expect(offeredHarness(offered, `claude-code`)).toBe(`claude-code`);
        expect(offeredHarness([`codex`], `claude-code`)).toBe(`native`);
        expect(offeredHarness(offered, `codex`)).toBe(`native`);
    });
});

import { CLAUDE_CODE_RUNTIME, type GuidanceFacts, guidanceParagraphs, otherRuntime } from "../guidance.js";
import { hostAudioGuidance } from "./host-audio.js";

const NOTHING_MOUNTED: GuidanceFacts = {
    runtime: CLAUDE_CODE_RUNTIME,
    unattended: false,
    browserOutputDir: undefined,
    browserAccounts: false,
    desktop: false,
    diagnostics: false,
    terminal: false,
    hostDevices: undefined,
    ownBrowsers: undefined,
};

const idsOf = (facts: GuidanceFacts): string[] => guidanceParagraphs(facts).map(({ id }) => id);

test("the paragraph rides only the turns that mounted the audio tools", () => {
    expect(idsOf({ ...NOTHING_MOUNTED, audio: true })).toContain("audio");
    expect(idsOf(NOTHING_MOUNTED)).not.toContain("audio");
    expect(idsOf({ ...NOTHING_MOUNTED, audio: false })).not.toContain("audio");
});

test("it names the tools as the runtime spells them, the raw-sound doors, the consent and the CPU", () => {
    const claude = hostAudioGuidance({ runtime: CLAUDE_CODE_RUNTIME });
    expect(claude).toContain("`mcp__audio__listen`");
    expect(claude).toContain("`mcp__audio__transcript`");
    expect(claude).toContain("Load them with ToolSearch (`+audio`).");
    expect(claude).toContain("`host-audio record <device>:output -o out.wav`");
    expect(claude).toContain("`ffmpeg -f pulse -i <device>.output out.wav`");
    expect(claude).toContain("`<device>:mic:<endpoint>`");
    expect(claude).toContain("`<device>.mic.<endpoint>`");
    expect(claude).toContain("never start listening or recording unasked");
    expect(claude).toContain('`capabilities request <device> --set hearOutput=on --why "…"`');
    expect(claude).toContain("never route around it");
    expect(claude).toContain("runs on this sandbox's CPU, never through `gpu-run`");
    const other = hostAudioGuidance({ runtime: otherRuntime("shell", "intentic_") });
    expect(other).toContain("`intentic_audio_listen`");
    expect(other).not.toContain("ToolSearch");
});

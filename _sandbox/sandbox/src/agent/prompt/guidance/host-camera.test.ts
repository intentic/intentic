import { CLAUDE_CODE_RUNTIME, type GuidanceFacts, guidanceParagraphs, otherRuntime } from "../guidance.js";
import { hostCameraGuidance } from "./host-camera.js";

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

test("the paragraph rides only the turns that mounted the camera tools", () => {
    expect(idsOf({ ...NOTHING_MOUNTED, camera: true })).toContain("camera");
    expect(idsOf(NOTHING_MOUNTED)).not.toContain("camera");
    expect(idsOf({ ...NOTHING_MOUNTED, camera: false })).not.toContain("camera");
    expect(idsOf({ ...NOTHING_MOUNTED, audio: true })).not.toContain("camera");
});

test("it names the tools as the runtime spells them, host-camera's doors, the consent and the switch to ask for", () => {
    const claude = hostCameraGuidance({ runtime: CLAUDE_CODE_RUNTIME });
    expect(claude).toContain("`mcp__camera__snapshot`");
    expect(claude).toContain("`mcp__camera__watch`");
    expect(claude).toContain("They are available through ToolSearch (`+camera`).");
    expect(claude).toContain("`host-camera snap <device>:default -o shot.jpg`");
    expect(claude).toContain("`host-camera serve <device>:default --port 8090`");
    expect(claude).toContain("require the owner's request");
    expect(claude).toContain("authorized only for its duration");
    expect(claude).toContain('`capabilities request <device> --set seeCamera=on --why "…"`');
    expect(claude).toContain("do not extend that grant");
    const other = hostCameraGuidance({ runtime: otherRuntime("shell", "intentic_") });
    expect(other).toContain("`intentic_camera_snapshot`");
    expect(other).not.toContain("ToolSearch");
    // A Claude turn that starts without them is pointed at their loader instead.
    const held = hostCameraGuidance({ runtime: CLAUDE_CODE_RUNTIME, reachLoaders: ["camera"] });
    expect(held).toContain("`mcp__reach__camera` loads them for the rest of the turn.");
    expect(held).not.toContain("ToolSearch");
});

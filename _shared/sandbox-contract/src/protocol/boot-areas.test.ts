import { bootAreaOpen, bootAreaState } from "./boot-areas.js";

const boot = { ready: false, startedAt: 0, steps: [] };

it("reads an area as the daemon reports it", () => {
    expect(bootAreaState({ ...boot, areas: { files: "open", agents: "opening", settings: "degraded" } }, "files")).toBe("open");
    expect(bootAreaState({ ...boot, areas: { agents: "opening" } }, "agents")).toBe("opening");
    // Open, with one of its steps failed.
    expect(bootAreaOpen({ ...boot, areas: { settings: "degraded" } }, "settings")).toBe(true);
});

it("goes by the whole boot where the daemon is older, names no such area, or says what this reader does not know", () => {
    expect(bootAreaState(boot, "files")).toBe("opening");
    expect(bootAreaState({ ...boot, ready: true }, "files")).toBe("open");
    expect(bootAreaState({ ...boot, areas: { agents: "open" } }, "files")).toBe("opening");
    expect(bootAreaState({ ...boot, areas: { files: "half" } }, "files")).toBe("opening");
    expect(bootAreaState({ ...boot, ready: true, areas: { files: "half" } }, "files")).toBe("open");
});

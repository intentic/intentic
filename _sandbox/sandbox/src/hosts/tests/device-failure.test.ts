import { failureForCard } from "../idle/device-failure.js";

// shinobi-society, 2026-12-13: "Apply now" failed, and the card showed the machine agent's sentence followed by the
// whole docker build ic printed, its reason at the very end, out of sight.
const build = [
    "intentic: building intentic-sandbox-env-sandbox-a4ba63bf2aa5:04e418450a2d from the approved overlay…",
    "#0 building with \"default\" instance using docker driver",
    "",
    "#1 [internal] load build definition from Dockerfile",
    "#1 DONE 0.2s",
    "",
    ...Array.from({ length: 40 }, (_, at) => `#${at + 2} CACHED`),
    "#42 naming to docker.io/library/intentic-sandbox-env-sandbox-a4ba63bf2aa5:04e418450a2d done",
];
const stop = [
    "error: Nothing changed: this change cannot go into the running sandbox.",
    "   problem: it is built on a different base image than the one this sandbox runs.",
    "   fix:     rebuild it instead, which restarts the sandbox: ic sandbox rebuild sandbox-a4ba63bf2aa5 04e418450a2d",
];

test("keeps the device's sentence and ic's reason, not the build that came before it", () => {
    const failure = `That apply failed on this device.\n\n${[...build, ...stop].join("\n")}`;
    expect(failureForCard(failure)).toBe(
        [
            "That apply failed on this device.",
            "",
            "Nothing changed: this change cannot go into the running sandbox.",
            "   problem: it is built on a different base image than the one this sandbox runs.",
            "   fix:     rebuild it instead, which restarts the sandbox: ic sandbox rebuild sandbox-a4ba63bf2aa5 04e418450a2d",
        ].join("\n"),
    );
});

test("takes the last stop block, as the runner flow's ic prints it too, with Windows line ends", () => {
    const failure = `That rebuild failed on this device.\r\n\r\n${["error: an earlier word", ...build, "intentic: error: Building the environment failed, so the sandbox is untouched."].join("\r\n")}`;
    expect(failureForCard(failure)).toBe("That rebuild failed on this device.\n\nBuilding the environment failed, so the sandbox is untouched.");
});

test("without a stop block, keeps the last lines ic printed", () => {
    const failure = `That apply failed on this device.\n\n${build.join("\n")}\n\n`;
    const said = failureForCard(failure).split("\n");
    expect(said.slice(0, 2)).toEqual(["That apply failed on this device.", ""]);
    expect(said.slice(2)).toEqual(build.filter((line) => line !== "").slice(-6));
});

test("a failure of one paragraph is kept whole", () => {
    expect(failureForCard("Manage sandboxes is off on rog.")).toBe("Manage sandboxes is off on rog.");
    expect(failureForCard("That apply failed on this device.\n\n")).toBe("That apply failed on this device.");
});

import { namesComputer, ownerStepOf, pushedShaOf, unreachableIn } from "./owner-steps.js";

// The line a fix agent opens its final message with when no commit fixes the failure (ci-fix.ts, OUTSIDE_THE_REPO).
test("reads the step a closing message opens with, and the rest of its paragraph", () => {
    const closing = [
        "Owner step: open item ipdmljdopicihjdlgiiplaiolngbinma in the Chrome Web Store dashboard,",
        "paste the downloads justification from STORE-LISTING.md, and Save draft.",
        "",
        "Then re-run the webstore publish workflow at v1.413.0.",
    ].join("\n");
    expect(ownerStepOf(closing)).toBe(
        "open item ipdmljdopicihjdlgiiplaiolngbinma in the Chrome Web Store dashboard, paste the downloads justification from STORE-LISTING.md, and Save draft.",
    );
});

test("finds it under markdown and further down, in any case", () => {
    expect(ownerStepOf("Summary first.\n\n**Owner step:** set the `NPM_TOKEN` secret.")).toBe("set the `NPM_TOKEN` secret.");
    expect(ownerStepOf("- owner STEP: renew the signing certificate")).toBe("renew the signing certificate");
});

test("is nothing for a closing that names no step, or an empty one", () => {
    expect(ownerStepOf("Fixed the typecheck in sandbox/src/ci.")).toBeUndefined();
    expect(ownerStepOf("Owner step:")).toBeUndefined();
    expect(ownerStepOf("")).toBeUndefined();
});

test("cuts a step that runs on past what a row can carry", () => {
    const step = ownerStepOf(`Owner step: ${"a".repeat(2_000)}`);
    expect(step?.length).toBe(600);
    expect(step?.endsWith("…")).toBe(true);
});

test("the commit a fix agent's closing line says it pushed, however the line is dressed", () => {
    expect(pushedShaOf("Fixed the parity test.\n\nPushed: 1a2b3c4d")).toBe("1a2b3c4d");
    expect(pushedShaOf("**Pushed:** `ABCDEF1234567`")).toBe("abcdef1234567");
    expect(pushedShaOf("- pushed: 1234567 to main")).toBe("1234567");
});

test("of two pushes the last is the one that measures, and a line naming no commit names nothing", () => {
    expect(pushedShaOf("Pushed: 1111111\nthen a second fix\nPushed: 2222222")).toBe("2222222");
    expect(pushedShaOf("Pushed: nothing, the push was refused")).toBeUndefined();
    expect(pushedShaOf("I pushed 1234567 to main")).toBeUndefined();
    expect(pushedShaOf("")).toBeUndefined();
});

// (2026-12-09) The computers a step waits on (device-return.ts): the ones it names, and the ones its turn was told are away.
test("a step names a computer as a word of its own, in any case, and no distro or longer word stands for it", () => {
    expect(namesComputer("on jurek, get Intentic's Docker engine running again", "jurek")).toBe(true);
    expect(namesComputer("Start Docker Desktop on `Jurek`.", "jurek")).toBe(true);
    expect(namesComputer("on jurek::wsl:Ubuntu, restart the runner", "jurek")).toBe(false);
    expect(namesComputer("on jurek::wsl:Ubuntu, restart the runner", "jurek::wsl:Ubuntu")).toBe(true);
    expect(namesComputer("report the progress", "rog")).toBe(false);
    expect(namesComputer("on radarsu-server-2", "radarsu-server")).toBe(false);
});

test("the computers a turn was told are not connected, by the key the door named", () => {
    const answered = `"jurek" is not connected right now: the device is asleep, offline, or its agent isn't running.\nthen "omen" is not connected right now`;
    expect(unreachableIn(answered)).toEqual(["jurek", "omen"]);
    expect(unreachableIn("jurek answered")).toEqual([]);
});

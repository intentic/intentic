import { cacheProblem } from "../apt-cache-rule.js";
import { APP_MARKER, appOf, appProblem, appSteps } from "./apps.js";
import { AUTO_MARKER, draftContent, stepFor } from "../auto-drafts.js";
import { draftProblem } from "../environment.js";
import { blockProse } from "../overlay-blocks.js";

// What `environment install <package>` declares: the step is planned from the package name alone, so it has to be one
// the draft checks take as it is, and readable back as an app by `list` and `remove`.

describe("an app installed by name", () => {
    it("is planned as its marker, a line saying why, and the auto-drafter's own apt step", () => {
        const steps = appSteps("apt", "gimp");
        expect(steps.split("\n")[0]).toBe(`${APP_MARKER} apt gimp`);
        expect(steps).toContain(`${stepFor({ kind: "apt", tool: "gimp" })}\n`);
        expect(steps).toContain("--mount=type=cache,target=/var/cache/apt,sharing=locked");
        expect(steps).toContain("--mount=type=cache,target=/var/lib/apt/lists,sharing=locked");
        expect(steps).toContain("apt-get install -y --no-install-recommends gimp");
        // Filed through proposeDraft, whose two checks refuse anything else.
        expect(draftProblem(steps)).toBeUndefined();
        expect(cacheProblem(steps)).toBeUndefined();
        // The card's prose skips the marker, as it skips every `intentic:` line, and reads the reason.
        expect(blockProse(steps)).toBe("gimp, installed by name with `environment install gimp` and declared here so every rebuild brings it back.");
    });

    it("is read back off its own block and no other", () => {
        expect(appOf(appSteps("apt", "libreoffice-writer"))).toEqual({ manager: "apt", name: "libreoffice-writer" });
        expect(appOf(`\n\n${appSteps("apt", "g++")}`)).toEqual({ manager: "apt", name: "g++" });
        // The auto-drafter's block and a hand-written one are not apps: `remove` leaves them to the Environment card.
        const auto = draftContent({ tool: "gimp", kind: "apt", sessions: ["s1", "s2"], commands: [], firstAt: 0, lastAt: 0, count: 2 }, stepFor({ kind: "apt", tool: "gimp" })!);
        expect(auto.startsWith(AUTO_MARKER)).toBe(true);
        expect(appOf(auto)).toBeUndefined();
        expect(appOf("# gimp, by hand\nRUN apt-get install -y gimp")).toBeUndefined();
        expect(appOf(`${APP_MARKER} flatpak org.gnome.Calculator\nRUN true`)).toBeUndefined();
    });

    it.each(["gimp", "libreoffice-calc", "g++", "python3.13", "0ad"])("takes the Debian package name %s", (name) => {
        expect(appProblem("apt", name)).toBeUndefined();
    });

    // A Flathub ref is refused by name rather than half-installed: Flatpak cannot run its apps in a sandbox container.
    it.each(["Gimp", "org.gnome.Calculator", "gimp; rm -rf /", "-y", "a", "x".repeat(65), ""])("refuses %j", (name) => {
        expect(appProblem("apt", name)).toContain("is not a Debian package name");
    });
});

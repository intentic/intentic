import { cacheProblem, instructionsOf } from "../apt-cache-rule.js";
import { AUTO_MARKER } from "../auto-drafts.js";
import { draftProblem } from "../environment.js";
import { APP_MARKER, appOf, appProblem, appSteps } from "./apps.js";

// What `environment install <package>` declares: planned from the package name alone, so it has to pass the draft checks as
// it is, and be read back as an app by `list` and `remove`.

test("an app's block passes the checks every proposal is held to, and is read back as that app", () => {
    const steps = appSteps("apt", "g++");
    expect(steps).toContain("apt-get install -y --no-install-recommends g++");
    expect(draftProblem(steps)).toBeUndefined();
    expect(cacheProblem(steps)).toBeUndefined();
    expect(appOf(`\n\n${steps}`)).toEqual({ manager: "apt", name: "g++" });
});

// Each way a maker offers its package: one address, a release page, a download page, an apt repository.
test.each([
    ["discord", "/tmp/intentic-discord.deb"],
    ["obsidian", "/tmp/intentic-obsidian.deb"],
    ["craft-anything", "/tmp/intentic-craft-anything.deb"],
    ["slack-desktop", "/tmp/intentic-slack-desktop.deb"],
    ["signal-desktop", "signal-desktop"],
])("a maker's own package, %s, is a step the image can run and is read back as an app", async (name, target) => {
    const steps = appSteps("apt", name);
    expect(steps).toContain(`apt-get install -y --no-install-recommends ${target}`);
    expect(draftProblem(steps)).toBeUndefined();
    expect(cacheProblem(steps)).toBeUndefined();
    expect(appOf(steps)).toEqual({ manager: "apt", name });
    const [run] = instructionsOf(steps);
    const shell = run!.replace(/^RUN (?:--mount=\S+ \\\n\s*)+/, "");
    const read = Bun.spawnSync(["sh", "-n", "-c", shell]);
    expect(read.stderr.toString()).toBe("");
});

test.each([`${AUTO_MARKER} gimp\nRUN true`, "# gimp, by hand\nRUN apt-get install -y gimp", `${APP_MARKER} flatpak org.gnome.Calculator\nRUN true`])(
    "a block nothing but `environment install` wrote is no app: %j",
    (body) => {
        expect(appOf(body)).toBeUndefined();
    },
);

test("only a Debian package name is taken, so nothing reaches a shell or apt as anything else", () => {
    for (const name of ["libreoffice-calc", "g++", "python3.13", "0ad"]) {
        expect(appProblem("apt", name)).toBeUndefined();
    }
    for (const name of ["Gimp", "org.gnome.Calculator", "gimp; rm -rf /", "-y", "a", "x".repeat(65), ""]) {
        expect(appProblem("apt", name)).toContain("is not a Debian package name");
    }
});

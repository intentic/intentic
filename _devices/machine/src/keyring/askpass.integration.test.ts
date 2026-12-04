import { mkdir, mkdtemp, readFile, rm, writeFile,stat,utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AskpassPlace, type AskpassVariables, askpassStatus, displayPathIn, environmentFile, heldIn, installAskpass, shownAs, timestampIn, uninstallAskpass, type UserManager } from "./askpass.js";

// `keyring askpass install|uninstall|status` on Linux, in a temp HOME: the environment.d file it writes, the profile
// lines it hands the person, and that status reads back what install wrote.

let home: string;
let place: AskpassPlace;

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "keyring-askpass-"));
    // A `$` in the path: environment.d would expand it unescaped.
    place = { platform: "linux", home, path: join(home, "bin $x", "intentic-askpass") };
});

afterEach(async () => {
    await rm(home, { recursive: true, force: true });
});

const withBinary = async (): Promise<void> => {
    await mkdir(join(home, "bin $x"), { recursive: true });
    await writeFile(place.path, "#!/bin/sh\n");
};

test("refuses to point anything at an askpass that is not there", async () => {
    await expect(installAskpass(place)).rejects.toMatchObject({ code: "no-keyring" });
});

test("writes the four variables to environment.d, escaped, and hands back the lines a shell profile needs", async () => {
    await withBinary();
    const installed = await installAskpass(place);
    const file = environmentFile(home);
    expect(installed).toMatchObject({ installed: true, path: place.path, file });
    const escaped = place.path.replaceAll("$", "\\$");
    expect(await readFile(file, "utf8")).toContain(
        [`SSH_ASKPASS=${escaped}`, "SSH_ASKPASS_REQUIRE=prefer", `SUDO_ASKPASS=${escaped}`, `GIT_ASKPASS=${escaped}`].join("\n"),
    );
    expect(installed.profile).toEqual([
        `export SSH_ASKPASS='${place.path}'`,
        "export SSH_ASKPASS_REQUIRE='prefer'",
        `export SUDO_ASKPASS='${place.path}'`,
        `export GIT_ASKPASS='${place.path}'`,
    ]);
    expect(await askpassStatus(place)).toEqual({
        installed: true,
        path: place.path,
        variables: { SSH_ASKPASS: place.path, SSH_ASKPASS_REQUIRE: "prefer", SUDO_ASKPASS: place.path, GIT_ASKPASS: place.path },
    });
});

test("uninstall removes the file, and status then says it is not set", async () => {
    await withBinary();
    await installAskpass(place);
    const removed = await uninstallAskpass(place);
    expect(removed.installed).toBe(false);
    await expect(readFile(environmentFile(home), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await askpassStatus(place)).toEqual({ installed: false, path: place.path, variables: {} });
});

test("a file pointing somewhere else is not read as installed", async () => {
    await withBinary();
    await installAskpass(place);
    await writeFile(environmentFile(home), "SSH_ASKPASS=/usr/lib/ssh/x11-ssh-askpass\n");
    expect(await askpassStatus(place)).toMatchObject({ installed: false, variables: { SSH_ASKPASS: "/usr/lib/ssh/x11-ssh-askpass" } });
});

/* THE RUNNING SESSION (2026-12-04): the user manager is told what the file says, so programs it starts and the next
   sign-in have the variables even where it outlives a sign-out (linger); and status says when the desktop signed in now
   began before them, so its terminals have them only from the next sign-in. */

// A user manager that notes what it was told.
const manager = () => {
    const set: AskpassVariables[] = [];
    const unset: AskpassVariables[] = [];
    const fake: UserManager = {
        set: (variables) => {
            set.push(variables);
            return Promise.resolve();
        },
        unset: (variables) => {
            unset.push(variables);
            return Promise.resolve();
        },
    };
    return { told: { set, unset }, fake };
};

test("install sets the variables in the user manager, and says the desktop signed in before it needs a fresh sign-in", async () => {
    await withBinary();
    const { told, fake } = manager();
    const signedIn = Date.now() - 60_000;
    const here: AskpassPlace = { ...place, manager: fake, signedInAt: () => Promise.resolve(signedIn) };
    expect(await installAskpass(here)).toMatchObject({ installed: true, nextSignIn: true });
    expect(told.set).toEqual([{ SSH_ASKPASS: place.path, SSH_ASKPASS_REQUIRE: "prefer", SUDO_ASKPASS: place.path, GIT_ASKPASS: place.path }]);
    expect(await askpassStatus(here)).toMatchObject({ installed: true, nextSignIn: true });
    // Signed in again since: the desktop has it now.
    const later: AskpassPlace = { ...here, signedInAt: () => Promise.resolve(Date.now() + 1000) };
    expect((await askpassStatus(later)).nextSignIn).toBeUndefined();
    // Nobody signed in at a screen: nothing to wait for.
    expect((await askpassStatus({ ...here, signedInAt: () => Promise.resolve(undefined) })).nextSignIn).toBeUndefined();
});

test("install leaves an unchanged file as it was, so setting it up again does not ask for another sign-in", async () => {
    await withBinary();
    await installAskpass(place);
    const file = environmentFile(home);
    const long = new Date(Date.now() - 3_600_000);
    await utimes(file, long, long);
    const here: AskpassPlace = { ...place, manager: manager().fake, signedInAt: () => Promise.resolve(Date.now() - 60_000) };
    expect((await installAskpass(here)).nextSignIn).toBeUndefined();
    expect((await stat(file)).mtimeMs).toBe(long.getTime());
});

test("uninstall takes the same variables out of the user manager, and leaves it alone when nothing was set", async () => {
    await withBinary();
    const { told, fake } = manager();
    const here: AskpassPlace = { ...place, manager: fake };
    expect((await uninstallAskpass(here)).removed).toBe(false);
    expect(told.unset).toEqual([]);
    await installAskpass(here);
    expect((await uninstallAskpass(here)).removed).toBe(true);
    expect(told.unset).toEqual(told.set);
});

test("only what still holds this askpass's values is taken out of the user manager, quoted as systemd prints it", () => {
    const ours: AskpassVariables = { SSH_ASKPASS: "/home/jan kowalski/bin/intentic-askpass", SSH_ASKPASS_REQUIRE: "prefer", SUDO_ASKPASS: "/home/jan kowalski/bin/intentic-askpass" };
    expect(shownAs("/home/ana/bin/intentic-askpass")).toBe("/home/ana/bin/intentic-askpass");
    expect(shownAs("/home/jan kowalski/it's")).toBe("$'/home/jan kowalski/it\\'s'");
    const shown = ["HOME=/home/jan kowalski", "SSH_ASKPASS=$'/home/jan kowalski/bin/intentic-askpass'", "SSH_ASKPASS_REQUIRE=prefer", "SUDO_ASKPASS=/usr/bin/ksshaskpass", ""].join("\n");
    expect(heldIn(shown, ours)).toEqual(["SSH_ASKPASS", "SSH_ASKPASS_REQUIRE"]);
});

test("reads when the desktop signed in from logind's answers over busctl", () => {
    expect(displayPathIn(`(so) "2" "/org/freedesktop/login1/session/_32"`)).toBe("/org/freedesktop/login1/session/_32");
    expect(displayPathIn(`(so) "" "/"`)).toBeUndefined();
    expect(timestampIn("t 1796366424836488")).toBe(1_796_366_424_836);
    expect(timestampIn("t 0")).toBeUndefined();
});

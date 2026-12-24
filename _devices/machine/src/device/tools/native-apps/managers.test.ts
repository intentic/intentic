import { createAppJobs, type StepRunner } from "./app-jobs.js";
import {
    aptInstall,
    aptLine,
    aptRemove,
    availableManagers,
    brewLine,
    type JobPlan,
    type ManagerHost,
    type RootHost,
    rootRoute,
    simulatedRemovals,
    WINGET,
    wingetInstall,
    wingetLine,
    wingetReader,
} from "./managers.js";

// The package managers, as their output and exit codes are read: winget's, Flatpak's, apt's and Homebrew's. Their
// commands are never run here; a runner answers each with what the manager would print.

interface Answer {
    readonly lines?: readonly string[];
    readonly exitCode?: number;
}

// One job run to its end over these answers: what ran, and how the job ended.
const runPlan = async (plan: JobPlan, answer: (command: string, args: readonly string[]) => Answer) => {
    const ran: string[] = [];
    const runner: StepRunner = async (command, args, options) => {
        ran.push([command, ...args].join(" "));
        const said = answer(command, args);
        for (const line of said.lines ?? []) {
            options.onLine(line);
        }
        return { exitCode: said.exitCode ?? 0, aborted: false, timedOut: false };
    };
    const jobs = createAppJobs({ runner });
    const job = jobs.start({ op: "install", name: "It", plan });
    await jobs.idle();
    return { ran, job: jobs.read(job.id) };
};

test("winget's output says when it downloads, how far, and when its installer runs", () => {
    expect(wingetLine("Downloading https://cdn.example/GIMP-setup.exe")).toEqual({ phase: "download", detail: null });
    expect(wingetLine("  ██████████▒▒▒▒▒▒▒▒  12.0 MB / 98.5 MB")).toEqual({ phase: "download", progress: { done: 12582912, total: 103284736 } });
    expect(wingetLine("  ████████████████████  98.5 MB / 98.5 MB")).toEqual({ phase: "install", progress: null });
    expect(wingetLine("  ██████████▒▒▒▒▒▒▒▒▒▒  50%")).toEqual({ progress: { done: 50, total: 100 } });
    expect(wingetLine("Successfully verified installer hash")).toBeUndefined();
});

// Where winget draws no bar, nothing says 98.5 of 98.5 MB: the line after the download, in any language, does.
test("winget's installer runs once the first plain line follows a download, with or without its bar", () => {
    const phases = (lines: readonly string[]) => {
        const read = wingetReader();
        return lines.map((line) => read(line)?.phase);
    };
    expect(phases(["Found GIMP [GIMP.GIMP]", "Downloading https://cdn.example/GIMP-setup.exe", "Zweryfikowano skrót instalatora", "Starting package install..."])).toEqual([
        undefined,
        "download",
        "install",
        undefined,
    ]);
    expect(phases(["Downloading https://cdn.example/a.exe", "\\", "  ██████▒▒▒▒  50%", "hash", "Downloading https://cdn.example/b.exe", "hash"])).toEqual([
        "download",
        undefined,
        undefined,
        "install",
        "download",
        "install",
    ]);
});

// A package with only a machine-wide installer refuses `--scope user` with its own code; the second try asks Windows
// for an administrator, which shows a prompt on the computer's screen.
test("winget installs for this user first, and for every user only when the package has no installer for one", async () => {
    const { ran, job } = await runPlan(wingetInstall("Git.Git"), (_command, args) => ({
        exitCode: args.includes("--scope") ? WINGET.noApplicableInstaller : 0,
    }));
    expect(ran).toEqual([
        "winget.exe install --id Git.Git --exact --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity --scope user",
        "winget.exe install --id Git.Git --exact --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity",
    ]);
    expect(job?.phase).toBe("done");
    expect(job?.log).toContain("It has no installer for one user alone: installing it for every user, which Windows asks an administrator's yes for.");
});

test("winget's own codes are said in words, an already installed package is done, and a Store id is the Store's", async () => {
    expect((await runPlan(wingetInstall("Nope.Nope"), () => ({ exitCode: WINGET.noPackageFound }))).job?.error).toBe('winget knows no package "Nope.Nope".');
    expect((await runPlan(wingetInstall("GIMP.GIMP"), () => ({ exitCode: WINGET.alreadyInstalled }))).job?.phase).toBe("done");
    const failed = await runPlan(wingetInstall("GIMP.GIMP"), () => ({ exitCode: 0x8a150999, lines: ["Installer failed with exit code: 1603"] }));
    expect(failed.job?.error).toBe("winget failed (exit 2316634521): Installer failed with exit code: 1603 (0x8A150999)");
    expect((await runPlan(wingetInstall("9NBLGGH4NNS1"), () => ({}))).ran[0]).toContain("--source msstore");
});

test("apt's status lines are read the same in every language", () => {
    expect(aptLine("dlstatus:1:12.5:Retrieving file 1 of 3")).toEqual({ phase: "download", progress: { done: 13, total: 100 }, detail: "Retrieving file 1 of 3", waiting: null });
    expect(aptLine("pmstatus:gimp:80:Installing gimp (amd64)")).toEqual({ phase: "install", progress: { done: 80, total: 100 }, detail: "Installing gimp (amd64)", waiting: null });
    expect(aptLine("Reading package lists...")).toBeUndefined();
    expect(simulatedRemovals(["Reading package lists...", "Remv gimp [2.10.36-3]", "Remv gimp-data [2.10.36-3]"])).toEqual(["gimp", "gimp-data"]);
});

test("Homebrew's steps are its phases", () => {
    expect(brewLine("==> Downloading https://download.gimp.org/gimp.dmg")).toEqual({ phase: "download", progress: null });
    expect(brewLine("######################################################################## 100.0%")).toEqual({ progress: { done: 100, total: 100 } });
    expect(brewLine("==> Moving App 'GIMP.app' to '/Applications/GIMP.app'")?.phase).toBe("install");
});

const rootHost = (over: Partial<RootHost> = {}): RootHost => ({
    uid: () => 1000,
    sudoWithoutPassword: async () => false,
    has: async () => true,
    env: { DISPLAY: ":0" },
    ...over,
});

// Never a password prompt nobody sees: root is reached without asking, or through pkexec's prompt on a screen, or not.
test("root is reached as root, through sudo that asks nothing, or through pkexec's prompt on a screen, or not at all", async () => {
    expect(await rootRoute(rootHost({ uid: () => 0 }))).toEqual({ prefix: [], asks: false });
    expect(await rootRoute(rootHost({ sudoWithoutPassword: async () => true }))).toEqual({ prefix: ["sudo", "-n"], asks: false });
    expect(await rootRoute(rootHost())).toEqual({ prefix: ["pkexec"], asks: true });
    expect(await rootRoute(rootHost({ env: {} }))).toBeUndefined();
    expect(await rootRoute(rootHost({ has: async (program) => program === "sudo" }))).toBeUndefined();
});

test("a Debian package installs through the root route, its prompt said while it is up", async () => {
    const { ran, job } = await runPlan(aptInstall("gimp", async () => ({ prefix: ["pkexec"], asks: true })), () => ({ lines: ["pmstatus:gimp:50:Unpacking gimp"] }));
    expect(ran[0]).toMatch(/^pkexec sh -c export DEBIAN_FRONTEND=noninteractive\n[^]* -- "\$1" sh gimp$/);
    expect(job?.phase).toBe("done");
    expect(job?.waiting).toBeUndefined();
    const dismissed = await runPlan(aptInstall("gimp", async () => ({ prefix: ["pkexec"], asks: true })), () => ({ exitCode: 126 }));
    expect(dismissed.job?.error).toBe("The password prompt on this computer was dismissed.");
    expect((await runPlan(aptInstall("gimp", async () => undefined), () => ({}))).job?.error).toMatch(/no passwordless sudo, and no pkexec/);
});

test("a Debian package is removed only when apt would take nothing else with it", async () => {
    const both = await runPlan(aptRemove("gimp", async () => ({ prefix: [], asks: false })), () => ({ lines: ["Remv gimp [2.10]", "Remv gimp-plugin-registry [9]"] }));
    expect(both.ran).toEqual(["apt-get -s remove -- gimp"]);
    expect(both.job?.error).toBe('Removing "gimp" would also remove gimp-plugin-registry, so it was not done from here. Remove it on the computer itself if that is meant.');
    const alone = await runPlan(aptRemove("gimp", async () => ({ prefix: [], asks: false })), (command) => ({ lines: command === "apt-get" ? ["Remv gimp [2.10]"] : [] }));
    expect(alone.ran[1]).toMatch(/^sh -c .*apt-get remove .* sh gimp$/);
    expect(alone.job?.phase).toBe("done");
});

const managerHost = (over: Partial<ManagerHost>): ManagerHost => ({
    platform: "linux",
    has: async () => true,
    wingetAnswers: async () => true,
    brew: async () => "/opt/homebrew/bin/brew",
    root: async () => ({ prefix: ["sudo", "-n"], asks: false }),
    ...over,
});

test("each computer installs with the managers it has, Flatpak before apt, and apt only with a way to root", async () => {
    expect(await availableManagers(managerHost({}))).toEqual(["flatpak", "debian"]);
    expect(await availableManagers(managerHost({ root: async () => undefined }))).toEqual(["flatpak"]);
    expect(await availableManagers(managerHost({ has: async (program) => program !== "flatpak" }))).toEqual(["debian"]);
    expect(await availableManagers(managerHost({ platform: "win32" }))).toEqual(["winget"]);
    expect(await availableManagers(managerHost({ platform: "win32", wingetAnswers: async () => false }))).toEqual([]);
    expect(await availableManagers(managerHost({ platform: "darwin" }))).toEqual(["brew"]);
    expect(await availableManagers(managerHost({ platform: "freebsd" }))).toEqual([]);
});

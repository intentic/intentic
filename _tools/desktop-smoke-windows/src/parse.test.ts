import type { WindowInfo } from "@intentic/desktop-automation";
import {
    appExecutableName,
    asList,
    assistantReplied,
    controlTokenSeedScript,
    controlTokenStore,
    desktopReadiness,
    installedApp,
    missingEnvNames,
    ownedBy,
    pathHolds,
    prepareVerdict,
    publishedPort,
    runnerSupervision,
    sameStore,
    transcriptsSince,
} from "./parse.js";

// What the machine says, as each probe reads it: a wrong reading here fails a release for a reason that is not the app.

test("ConvertTo-Json's three shapes all read as a list", () => {
    expect([` \n `, `{"a":1}`, `[{"a":1},{"a":2}]`].map(asList)).toEqual([[], [{ a: 1 }], [{ a: 1 }, { a: 2 }]]);
});

test.each([
    [`{"messages":[{"role":"user","text":"ready"}]}`, false],
    [`{"messages":[{"role":"assistant","text":" READY \\n"}]}`, true],
    [`{"messages":[{"role":"assistant","text":"not ready"}]}`, false],
    [`not json`, false],
])("only the expected assistant bubble completes an agent turn: %s", (transcript, replied) => {
    expect(assistantReplied(transcript, `ready`)).toBe(replied);
});

test("the installed app is found by its exact name, its folder unquoted and its uninstall command left as Windows stores it", () => {
    const uninstall = `"C:\\Local\\Intentic\\uninstall.exe"`;
    const other = { DisplayName: `Intentic Helper`, InstallLocation: `C:\\x` };
    const app = { DisplayName: `Intentic`, DisplayVersion: `1.184.0`, InstallLocation: `"C:\\Local\\Intentic"`, UninstallString: uninstall };
    expect(installedApp([other, app], `Intentic`)).toEqual({ name: `Intentic`, version: `1.184.0`, installLocation: `C:\\Local\\Intentic`, uninstallString: uninstall });
    // No location is no install: a guessed path would name the wrong cause.
    for (const InstallLocation of [``, `""`]) {
        expect(installedApp([other, { ...app, InstallLocation }], `Intentic`)).toBeUndefined();
    }
});

test("the app's executable is found among its sidecars, whatever order and case the folder lists them in", () => {
    const sidecars = [`INTENTIC-IC.EXE`, `Uninstall.exe`, `Intentic-Files.exe`, `intentic_explorer_menu.dll`];
    expect(appExecutableName([...sidecars, `intentic-desktop.exe`])).toBe(`intentic-desktop.exe`);
    expect(appExecutableName(sidecars)).toBeUndefined();
});

test("a published host port is read off docker port, and its absence is not a port", () => {
    expect([`0.0.0.0:28122\r\n[::]:28122\r\n`, `\n \n`].map(publishedPort)).toEqual([28122, undefined]);
});

test("the seeded token store is written unexpanded into a directory made for it, and compared as the daemon reads it", () => {
    const store = controlTokenStore(`deadbeef`);
    expect(controlTokenSeedScript(`/history/identity/control-tokens.json`, store)).toBe(
        `mkdir -p /history/identity && cat > /history/identity/control-tokens.json <<'STORE'\n${store}\nSTORE`,
    );
    expect(sameStore(store, `${store.replace(`{"tokens"`, `{\r\n"tokens"`)}\n`)).toBe(true);
    for (const other of [controlTokenStore(`cafebabe`), ``, `{"tokens":[`]) {
        expect(sameStore(store, other)).toBe(false);
    }
});

// A trial build of the app open on the runner's own desktop was counted as the installed one (run 51218714520).
test("a window belongs to the app by its process, so neither its title nor another copy of the app does", () => {
    const mapped = (title: string, pid?: number): WindowInfo => ({
        id: title,
        title,
        app: `intentic-desktop`,
        bounds: { x: 0, y: 0, width: 1, height: 1 },
        focused: false,
        ...(pid === undefined ? {} : { pid }),
    });
    const desktop = [mapped(`Setting up`, 10), mapped(`Browser - Intentic`, 20), mapped(`Intentic`)];
    expect(ownedBy(desktop, new Set([10, 11])).map((window) => window.title)).toEqual([`Setting up`]);
});

test.each([
    [`hand-started`, []],
    [`hand-started`, [{ State: `Ready`, Repetition: `PT3M` }]],
    [`no-watchdog`, [{ State: `Running`, Repetition: `  ` }]],
    [`supervised`, [{ State: `running`, Repetition: `PT3M` }]],
])("a runner is told apart as %s", (kind, tasks) => {
    expect(runnerSupervision(tasks).kind).toBe(kind as ReturnType<typeof runnerSupervision>["kind"]);
});

test("a container's environment answers which names arrived, an empty value counting as none", () => {
    const names = [`GRANT`, `INGRESS_URL`];
    expect(missingEnvNames(`PATH=/usr/bin\r\nGRANT=ig1.YWJj==\r\nINGRESS_URL=   \r\n`, names)).toEqual([`INGRESS_URL`]);
    expect(missingEnvNames(``, names)).toEqual(names);
});

/* Whether this desktop can be driven, the check whose absence cost two failed releases: the doctor looked for the
 * foreground window in the window list, which a lock screen is not in. */
test("a desktop is refused while the lock screen holds the keyboard, and otherwise says who does", () => {
    const open = [{ id: `21`, title: `Intentic`, app: `intentic`, bounds: { x: 0, y: 0, width: 1, height: 1 }, focused: false }];
    const held = (app: string, id = `9001`, title = ``) => ({ locked: false, foreground: { id, title, app } });
    expect(desktopReadiness(open, { locked: false, foreground: undefined }).drivable).toBe(true);
    expect(desktopReadiness(open, held(`intentic`, `21`, `Intentic`)).drivable).toBe(true);
    // Drivable, but a holder no listing returns is how the lock screen arrived, so the next one is described.
    expect(desktopReadiness(open, held(`ApplicationFrameHost`))).toMatchObject({ drivable: true, summary: expect.stringContaining(`no enumeration of this desktop returns`) });
    for (const refused of [held(`LockApp`), held(`logonui`), { ...held(`intentic`), locked: true }]) {
        expect(desktopReadiness(open, refused)).toMatchObject({ drivable: false, remedy: expect.any(String) });
    }
});

test("the terminal command's folder is on a PATH only as a whole entry, whatever its case or trailing backslash", () => {
    const bin = `C:\\Users\\a\\Intentic\\bin`;
    expect([`C:\\x;${bin.toUpperCase()}\\;C:\\y`, `C:\\x;${bin}\\extra`, `;;`].map((path) => pathHolds(path, bin))).toEqual([true, false, false]);
});

test("ic's dry run reads as its state and the requirements it left unmet, and one cut short decides nothing", () => {
    const unmet = `Checking this PC\r\nintentic-requirement: {"action":"fix","id":"engine-start","title":"the intentic engine running"}\r\n`;
    expect(prepareVerdict(`${unmet}intentic-prepare-summary: {"state":"needsSetup","met":[{"id":"wsl"}]}`)).toBe(`needsSetup (engine-start)`);
    expect(prepareVerdict(`intentic-prepare-summary: {"state":"ready","met":[]}\n`)).toBe(`ready`);
    expect(prepareVerdict(unmet)).toBeUndefined();
});

test("a handed-over setup's transcripts are the runs written since, oldest first", () => {
    const files = [
        { name: `desktop-setup-2.log`, modifiedMs: 1_900 },
        { name: `desktop-agent-install-1.log`, modifiedMs: 1_200 },
        { name: `desktop-setup-0.log`, modifiedMs: 999 },
        { name: `desktop-setup-2.out`, modifiedMs: 1_900 },
        { name: `machine-agent.log`, modifiedMs: 1_500 },
    ];
    expect(transcriptsSince(files, 1_000)).toEqual([`desktop-agent-install-1.log`, `desktop-setup-2.log`]);
});

import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { ScopeError } from "../policy.js";
import { assertNoDeviceGrant, assertNoSandboxPower, assertNoScreenTrust, describeResult, destructiveClasses, runCommand } from "./shell.js";
import { grantWith } from "../device-testing.js";

// What a command may do under the device's switches, judged before anything is spawned. Which command lines manage a
// sandbox, trust one with the screen or delete is the contract's to read, and tested there (policy/tests/); here is that
// each reading reaches the switch that answers for it. The commands that do run are harmless.

// The machine's own temporary folder, which exists on every platform.
const scopes = (overrides: Partial<DeviceScopes> = {}): DeviceScopes => grantWith(["shell", "screen"], { roots: tmpdir(), ...overrides });
const EVERYTHING = grantWith(["shell", "write", "screen", "control", "sandboxes", "destructive", "programs", "admin"], { roots: tmpdir() });
const refusal = async (command: string, grant: DeviceScopes, extra: { cwd?: string; in?: string } = {}): Promise<string> => {
    const failure = await runCommand({ command, ...extra }, grant).catch((error: unknown) => error);
    expect(failure, command).toBeInstanceOf(ScopeError);
    return String(failure);
};

const WINDOWS = process.platform === "win32";
const ABSENT = join(tmpdir(), "intentic-shell-test-absent");
const DELETE_ABSENT = WINDOWS
    ? `if (Test-Path -LiteralPath '${ABSENT}') { Remove-Item -Recurse -Force -LiteralPath '${ABSENT}' }`
    : `rm -rf '${ABSENT}'`;

test("a destructive command is refused by the name of its switch, wherever it would start or cross to, and runs once that is on", async () => {
    expect(await refusal("rm -rf /tmp/does-not-exist", scopes())).toContain("Run destructive commands");
    expect(await refusal("rm -rf /tmp/does-not-exist", scopes(), { in: "wsl:Arch" })).toContain("Run destructive commands");
    // Refused for the folder instead, it would send the reader to widen "Folders it may touch".
    const outside = await refusal("rm -rf /etc", scopes(), { cwd: "/etc" });
    expect(outside).toContain("Run destructive commands");
    expect(outside).not.toContain("Folders it may touch");
    expect((await runCommand({ command: DELETE_ABSENT }, scopes({ destructive: "on" }))).exitCode).toBe(0);
});

test("the shell switch is the outer question, here and in the other environment", async () => {
    expect(await refusal("echo hello", scopes({ shell: "off" }))).toContain("Run commands");
    expect(await refusal("echo hello", scopes({ shell: "off" }), { in: "windows" })).toContain("Run commands");
});

// Refusing a command that only mentions a delete taught people to leave `destructive` on for good; the other classes are the
// sandbox rulebook's, with a card and a person to answer it. Read at the `device` locus: a named volume here IS the database.
test.each<[string, readonly string[]]>([
    ["rm -rf ~", ["files.destructive", "system.destructive"]],
    ["rm -rf C:\\", ["files.destructive", "system.destructive"]],
    ["docker compose down -v", ["container.state"]],
    [`echo "rm -rf ~" >> notes.md`, []],
    ["wsl bash <<'EOF'\nrm -rf ~/project\nEOF", ["files.destructive"]],
    ["cat <<'EOF' > clean.sh\nrm -rf ~/project\nEOF", []],
    ["ls # not rm -rf ~", []],
    ["cat .env", []],
    ["git push --force origin main", []],
])("%s needs the destructive switch for %j", (command, classes) => {
    expect<readonly string[]>(destructiveClasses(command)).toEqual(classes);
});

// The sandbox tools refuse without "Manage sandboxes on this device"; `ic`, `docker` and the OS under them through the
// shell are the same tools by another door.
test.each([
    "ic sandbox restart work",
    "cd /tmp && ic sandbox rm other -y",
    "docker rm -f intentic-sandbox-other",
    "ic os update --apply",
    "os restart",
])("%s is refused while 'Manage sandboxes on this device' is off, and judged no further when it is on", async (command) => {
    expect(await refusal(command, scopes({ destructive: "on" }))).toContain(`"Manage sandboxes on this device" is switched off`);
    expect(() => assertNoSandboxPower(command, scopes({ sandboxes: "on" }))).not.toThrow();
});

test.each([
    "ic sandbox list --json",
    "ic os status --json",
    "docker restart postgres",
    "docker stop $(docker ps -q)",
    "git commit -m 'document docker stop intentic-sandbox-work'",
])("%s is untouched with the switch off", (command) => {
    expect(() => assertNoSandboxPower(command, scopes())).not.toThrow();
});

// The owner's alone, at the machine: no switch on this device's card hands any of them to an agent.
test.each([
    ["ic os recovery show", /Disk recovery/],
    ["os recovery-key", /Disk recovery/],
    ["cat /var/lib/os/recovery-key", /Disk recovery/],
    ["ic os ssh on --github somebody", /owner's to say/],
    ["env -u INTENTIC_AGENT_COMMAND ic os past on", /owner's to say/],
    ["ic os screen allow home --trusted", /Only the owner grants that/],
    [`printf '{"trusted":["home"]}' > /var/lib/intentic-os/screen-allowed.json`, /Only the owner grants that/],
    ["ic os devices allow home --kvm", /Only the owner grants that/],
    [`printf '{"kvm":["home"]}' > /var/lib/intentic-os/devices-allowed.json`, /Only the owner grants that/],
])("%s is refused with every switch on", async (command, why) => {
    expect(await refusal(command, EVERYTHING)).toMatch(why);
});

test("taking such leave away, reading it, and quoting the verb stay the shell's", () => {
    for (const command of [
        "ic os screen allow work",
        "ic os devices deny home --kvm",
        "echo 'ask the owner: ic os devices allow home --kvm'",
        "echo 'ic os recovery show'",
    ]) {
        expect(() => {
            assertNoSandboxPower(command, EVERYTHING);
            assertNoScreenTrust(command);
            assertNoDeviceGrant(command);
        }, command).not.toThrow();
    }
});

// The sandbox reads this answer back (hosts/device-commands.ts): a line starting "Exit code 0 (success)" is success, and
// the streams sit under their fences. Whatever else the summary says has to leave both where they are.
test("a cut answer says how much was left out, and still opens with the exit code over fenced streams", () => {
    const text = describeResult(
        {
            exitCode: 0,
            stdout: { text: "start\n… [4200 characters cut] …\nend", dropped: 4200 },
            stderr: { text: "warning", dropped: 0 },
            timedOut: false,
            lingering: true,
        },
        60_000,
    );
    expect(text).toMatch(/^Exit code 0 \(success\)\. .*4200 characters from the middle of stdout.*left something running/);
    expect(text).toEndWith("\n--- stdout ---\nstart\n… [4200 characters cut] …\nend\n--- stderr ---\nwarning");
});

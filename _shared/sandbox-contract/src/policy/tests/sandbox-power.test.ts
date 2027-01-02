import {
    deviceGrantCommands,
    isOsPower,
    managesSandbox,
    mayReachSandbox,
    type SandboxPowerOp,
    sandboxPowerCommands,
    screenTrustCommands,
    touchesOsRecovery,
    touchesScreenHistory,
    touchesScreenPin,
    touchesSshAccess,
} from "../sandbox-power.js";

const OWN = { slug: "work", container: "intentic-sandbox-work" };
const PREFIX = "intentic-sandbox-";

// The verb a command names, whether it ends a running sandbox's turns, and who it aims at (nobody: whichever one runs).
test.each<[string, SandboxPowerOp, "stops" | "keeps", readonly string[]]>([
    ["ic sandbox restart work", "restart", "stops", ["work"]],
    ["ic sandbox stop work", "stop", "stops", ["work"]],
    ["ic sandbox rm work", "remove", "stops", ["work"]],
    ["ic sandbox remove work -y", "remove", "stops", ["work"]],
    ["ic sandbox rebuild work 3f2a", "rebuild", "stops", ["work", "3f2a"]],
    ["ic sandbox update work --no-resume", "update", "stops", ["work"]],
    ["ic sandbox rollback work --to 1.315.0", "rollback", "stops", ["work"]],
    ["ic sandbox sleep work", "sleep", "stops", ["work"]],
    ["ic sandbox dev work", "dev", "stops", ["work"]],
    ["ic sandbox start work", "start", "keeps", ["work"]],
    ["ic sandbox apply work 3f2a", "apply", "keeps", ["work", "3f2a"]],
    ["ic sandbox prepare work --auto", "prepare", "keeps", ["work"]],
    // A resource ask restarts unless it is saved for later; a bare reshape applies what was saved.
    ["ic sandbox reshape work --memory 12g", "resize", "stops", ["work"]],
    ["ic sandbox reshape work", "resize", "stops", ["work"]],
    ["ic sandbox reshape work --memory 12g --later", "resize", "keeps", ["work"]],
    ["ic sandbox reshape work --forget", "resize", "keeps", ["work"]],
    ["ic sandbox shape work --when=now --set cpus=4", "resize", "stops", ["work"]],
    ["ic sandbox shape work --set cpus=4 --when next-restart", "resize", "keeps", ["work"]],
    // A flag's value is not a slug.
    ["ic sandbox update --channel stable", "update", "stops", []],
    ["ic sandbox restart 2>&1", "restart", "stops", []],
    ["ic sandbox restart | tee log", "restart", "stops", []],
    ["ic sandbox restart work; echo done", "restart", "stops", ["work"]],
    ["ic sandbox remove --all -y", "remove", "stops", []],
    ["ic sandbox backup-restore work --snapshot latest --into other -y", "restore", "stops", ["other"]],
    ["ic sandbox backup-restore work --snapshot latest --to /tmp/look", "restore", "keeps", []],
    ["ic sandbox connect --replace -y abc123", "connect", "stops", []],
    ["ic sandbox connect -y abc123", "connect", "keeps", []],
    // However a shell is told to find the program.
    ["& 'C:\\Users\\radar\\.intentic\\bin\\ic.exe' sandbox restart work", "restart", "stops", ["work"]],
    ["sudo ~/.intentic/bin/ic sandbox restart work", "restart", "stops", ["work"]],
    ["wsl -d archlinux -- ic sandbox restart work", "restart", "stops", ["work"]],
    ["IC SANDBOX RESTART work", "restart", "stops", ["work"]],
    ["docker stop intentic-sandbox-work", "stop", "stops", ["intentic-sandbox-work"]],
    ["docker kill a", "stop", "stops", ["a"]],
    ["docker rm -f a", "remove", "stops", ["a"]],
    ["docker.exe container restart -t 60 a b", "restart", "stops", ["a", "b"]],
    ["podman rm a", "remove", "stops", ["a"]],
    ["docker ps -q | xargs docker stop", "stop", "stops", []],
    // The machine's own OS: what reboots it stops every sandbox on it, what only stages for the next boot stops none.
    ["ic os update", "os-update", "keeps", []],
    ["ic os update --apply", "os-update", "stops", []],
    ["ic os rollback --apply", "os-rollback", "stops", []],
    ["ic os reboot", "os-reboot", "stops", []],
    ["ic os shutdown", "os-shutdown", "stops", []],
    ["ic os channel beta", "os-channel", "keeps", []],
    // Its own program's words for the same.
    ["os stage /var/tmp/release", "os-update", "keeps", []],
    ["os back", "os-rollback", "keeps", []],
    ["sudo -n /usr/bin/os restart", "os-reboot", "stops", []],
    ["sleep 5; os off", "os-shutdown", "stops", []],
])("%s is %s, %s, aimed at %j", (command, op, effect, targets) => {
    expect(sandboxPowerCommands(command)).toEqual([
        expect.objectContaining({ op, stops: effect === "stops", targets, unnamed: targets.length === 0, live: true }),
    ]);
});

test.each([
    "ic sandbox list --json",
    "ic sandbox logs work --tail 50",
    "intentic sandbox restart work",
    "ic runner remove build",
    "git commit -m 'document how ic works'",
    "docker logs intentic-sandbox-work",
    "docker start intentic-sandbox-work",
    "docker exec c kill -9 1",
    "docker compose stop",
    "ic os status --json",
    "ic os update --check --json",
    "ic os lock off",
    "os status --json",
    "os network",
    "magic os reboot",
    "echo cosmic os update",
])("%s manages no sandbox", (command) => {
    expect(sandboxPowerCommands(command)).toEqual([]);
});

test("every command in a line is read, in the order written, and one that is only text is not live", () => {
    expect(sandboxPowerCommands("ic os reboot && ic sandbox stop work").map((hit) => [hit.op, hit.targets])).toEqual([
        ["os-reboot", []],
        ["stop", ["work"]],
    ]);
    expect(sandboxPowerCommands("ic sandbox restart work")[0]?.span).toEqual({ start: 0, end: "ic sandbox restart".length });
    for (const text of ["echo 'ic sandbox restart work'", "# ic sandbox restart work", "echo 'ic os reboot'"]) {
        expect(sandboxPowerCommands(text).map((hit) => hit.live)).toEqual([false]);
    }
});

test.each([
    ["ic sandbox restart work", true],
    ["docker stop intentic-sandbox-work", true],
    // Docker knows no such container, but a card for a mistaken match costs less than a fleet cut unasked.
    ["docker stop work", true],
    ["ic sandbox update", true],
    ["ic sandbox remove --all", true],
    ["ic os reboot", true],
    // Only worked out when it runs.
    ["docker stop $(docker ps -q)", true],
    ['docker stop "$SANDBOX"', true],
    ["docker stop (docker ps -q)", true],
    ["docker rm intentic-sandbox-*", true],
    ["ic sandbox restart %NAME%", true],
    ["ic sandbox rebuild other 3f2a", false],
    ["docker stop intentic-sandbox-other", false],
    ["ic sandbox update --channel stable other", false],
])("%s may reach this sandbox: %p", (command, reaches) => {
    expect(sandboxPowerCommands(command).some((hit) => mayReachSandbox(hit, OWN))).toBe(reaches);
});

test.each([
    ["ic sandbox start other", true],
    ["os stage /var/tmp/release", true],
    ["docker rm -f intentic-sandbox-tunnel-abc", true],
    ["docker restart postgres", false],
    // The device cannot know a name worked out at run time.
    ["docker stop $(docker ps -q)", false],
])("%s is the device's Manage sandboxes switch's to answer: %p", (command, manages) => {
    expect(sandboxPowerCommands(command).some((hit) => managesSandbox(hit, PREFIX))).toBe(manages);
});

test("an OS op is the machine's, not one sandbox's", () => {
    expect([isOsPower({ op: "os-update" }), isOsPower({ op: "update" })]).toEqual([true, false]);
});

// Trusting a sandbox with the screen, and granting it controllers or KVM, are the owner's alone (Intentic OS,
// 2026-12-07): the verb, and any program naming the list it writes.
describe("what only the owner may grant", () => {
    const VERB = ["ic home"];
    const FILE = ["file "];
    const NONE: string[] = [];

    test.each<[string, typeof screenTrustCommands, string[]]>([
        ["/usr/bin/ic os screen allow --trusted home", screenTrustCommands, VERB],
        ["sudo ic os screen allow home --trusted=true && echo done", screenTrustCommands, VERB],
        ["IC=1 'ic' os screen allow home --trusted", screenTrustCommands, VERB],
        ['echo \'{"trusted":["home"]}\' > /var/lib/intentic-os/screen-allowed.json', screenTrustCommands, FILE],
        ["python3 -c \"open('/var/lib/intentic-os/screen-allowed.json','w')\"", screenTrustCommands, FILE],
        // A plain allow keeps the amber frame, and a later command's --trusted is not this one's.
        ["ic os screen allow home", screenTrustCommands, NONE],
        ["ic os screen deny home", screenTrustCommands, NONE],
        ["ic os screen allow home; some-tool --trusted", screenTrustCommands, NONE],
        ["echo 'run ic os screen allow home --trusted yourself'", screenTrustCommands, NONE],
        ["ic os devices allow home --controllers", deviceGrantCommands, VERB],
        ["IC=1 '/usr/bin/ic' os devices allow --controllers --kvm home", deviceGrantCommands, VERB],
        ["ic os devices allow home --microphone --camera", deviceGrantCommands, VERB],
        ['printf \'{"kvm":["home"]}\' > /var/lib/intentic-os/devices-allowed.json', deviceGrantCommands, FILE],
        ["ic os devices deny home --kvm", deviceGrantCommands, NONE],
        ["ic os devices status --json", deviceGrantCommands, NONE],
        ["# ic os devices allow home --controllers", deviceGrantCommands, NONE],
    ])("%s, read by %p: %j", (command, read, granted) => {
        const live = read(command).filter((hit) => hit.live);
        expect(live.map((hit) => `${hit.via} ${hit.targets.join(" ")}`)).toEqual(granted);
    });

    test.each([
        ["sudo ic os recovery show", true],
        ["os recovery-key", true],
        ["cat /var/lib/os/recovery-key", true],
        ["cat /var/lib/os/backup-key", true],
        ["xxd /var/lib/os/chip-secret", true],
        ["echo 'ic os recovery is the owner'", false],
        ["ic os status", false],
    ])("%s touches the recovery material: %p", (command, touches) => {
        expect(touchesOsRecovery(command)).toBe(touches);
    });

    test.each([
        ["echo 1234 | ic os lock set-pin", true],
        ["sudo ic os lock off", true],
        ["for p in $(seq 9999); do ic os lock check; done", true],
        ["cp /var/lib/intentic-os/screen-lock/pin .", true],
        ["ic os lock status --json", false],
        ["ic os power rest", false],
    ])("%s touches the screen's PIN: %p", (command, touches) => {
        expect(touchesScreenPin(command)).toBe(touches);
    });

    test.each([
        ["ic os ssh on --github somebody", true],
        ["sudo ic os ssh from anywhere", true],
        ["true && ic os ssh end all", true],
        ["tee -a /var/lib/os/ssh/settings", true],
        ["ic os ssh status --json", false],
        ["echo 'ask the owner: ic os ssh on'", false],
        ["ssh intentic@192.168.1.7 uptime", false],
    ])("%s touches who signs in over SSH: %p", (command, touches) => {
        expect(touchesSshAccess(command)).toBe(touches);
    });
});

describe("whether the last minutes of the screen are kept is the owner's", () => {
    test.each<[string, boolean]>([
        ["ic os past on", true],
        ["ic os past off", true],
        ["env -u INTENTIC_AGENT_COMMAND ic os past on", true],
        ["unset INTENTIC_AGENT_COMMAND; /usr/bin/ic os past on", true],
        ["ic os past keep", true],
        [`jq '.screenHistory = true' /etc/intentic/os.json > /tmp/n && cp /tmp/n /etc/intentic/os.json`, true],
        ["ic os past status --json", false],
        ["cat /etc/intentic/os.json", false],
        ["rg screenHistory _hosts/ic", false],
        ["echo 'ic os past on'", false],
    ])("%s touches the screen's history: %p", (command, touches) => {
        expect(touchesScreenHistory(command)).toBe(touches);
    });
});

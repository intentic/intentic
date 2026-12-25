import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { localDaemonPort } from "@intentic/sandbox-run";

// Proves the protocol a caller sees: NUL-framed env, allowlist here, a directive failure killing the process.

const exec = promisify(execFile);
const packageRoot = join(import.meta.dirname, "..", "..");
const TSX = join(packageRoot, "node_modules", ".bin", "tsx");
const CLI = join(packageRoot, "src", "cli.ts");

// A failed spawn must never look like a legitimate refusal: `code` distinguishes the two, `stderr` carries the reason.
const runProbes = async (args: string[]): Promise<{ stdout: string }> => exec(TSX, [CLI, "sandbox", "host-probes", ...args]);

// `env` is the probe's own environment (how a runner seeds a standing ask), merged over the test runner's so tsx still
// finds node.
const runVerb = async (
    args: string[],
    stdin: string,
    env: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string; code: number }> => {
    const child = exec(TSX, [CLI, "sandbox", "run-command", ...args], { env: { ...process.env, ...env } });
    child.child.stdin?.end(stdin);
    try {
        const { stdout, stderr } = await child;
        return { stdout, stderr, code: 0 };
    } catch (error) {
        const failure = error as { code?: number | string; stdout?: string; stderr?: string };
        if (typeof failure.code !== "number") {
            throw error;
        }
        return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", code: failure.code };
    }
};

// The fields a script hands over beside the env: the definition decoded and re-encoded on the way through, the base's
// digest from the probe's own environment (an older image ignores a variable it does not know, where it would refuse an
// unknown flag), the loopback port derived from the token the env already carries.
test("prints the canonical run command: replayed env filtered here, multi-line keys intact", async () => {
    const digest = `sha256:${"cd".repeat(32)}`;
    const definition = Buffer.from("schemaVersion = 1\n\n[settings]\nautoLand = false\n", "utf8").toString("base64");
    const port = localDaemonPort(sandboxIdFromToken("s3cret")!);
    const { stdout } = await runVerb(
        ["--slug", "s1", "--image", "img:new", "--base-image", "img:base", "--mounts", "shared:/agent-auth", "--definition-b64", definition],
        `OWNER_EMAIL=a@b.c\0SANDBOX_IMAGE=old:tag\0GOOGLE_CLIENT_ID=\0CONNECT_TOKEN=s3cret\0SANDBOX_BASE_DIGEST=sha256:${"00".repeat(32)}\0HOST_LABEL=l1\nl2\0`,
        { SANDBOX_BASE_DIGEST: digest },
    );
    expect(stdout).toContain("docker run -d --init");
    expect(stdout).toContain("-v shared:/agent-auth");
    expect(stdout).toContain("-e OWNER_EMAIL=a@b.c");
    expect(stdout).toContain(`-e SANDBOX_DEFINITION_SEED=${definition}`);
    expect(stdout).toContain(`-e SANDBOX_BASE_DIGEST=${digest}`);
    // The loopback listener (8788), not the tunnel origin (8787), which stays plain HTTP for the connector.
    expect(stdout).toContain(`-p 127.0.0.1:${port}:8788`);
    // Multi-line key rides as one quoted word: the reason the env channel is NUL-framed.
    expect(stdout).toContain("'HOST_LABEL=l1\nl2'");
    // Image identity is never replayed from the replaced container; empty vars are dropped.
    expect(stdout).not.toContain("old:tag");
    expect(stdout).not.toContain("00".repeat(32));
    expect(stdout).not.toContain("GOOGLE_CLIENT_ID");
});

test("--format json prints the argv for PowerShell to splat, and --no-local-publish drops only the shortcut", async () => {
    const { stdout } = await runVerb(["--slug", "s2", "--image", "i", "--base-image", "i", "--format", "json", "--no-local-publish"], "CONNECT_TOKEN=s3cret\0");
    const argv = JSON.parse(stdout) as string[];
    expect(argv[0]).toBe("run");
    expect(argv).toContain("--cap-add=SYS_ADMIN");
    expect(argv).toContain("intentic-workspace-s2:/work");
    expect(argv).not.toContain("-p");
    expect(argv.at(-1)).toBe("i");
});

// Two halves of the preflight protocol: `host-probes` says what to ask the host; `run-command --unsupported` emits the
// run without the flag but with the reason, so the daemon never has to guess why.
test("host-probes names what to ask the host, for what the overlay or the owner asked", async () => {
    // Independent invocations run concurrently: tsx startup is this file's cost, neither reads the other's result.
    // --host-runtime is attached: its values are docker flags, so a detached spelling would misparse them as ours.
    const [both, allOrNothing] = await Promise.all([
        // One line, not two: the union is deduped before probing.
        runProbes(["--runtime", "# intentic:runtime --gpus=all", "--host-runtime=--privileged --gpus=all"]),
        // --privileged is all-or-nothing: a host that refuses it must fail the launch outright, not limp.
        runProbes(["--runtime", "# intentic:runtime --privileged"]),
    ]);
    expect(both.stdout.trim().split("\n")).toEqual(["--gpus=all\truntime\tnvidia"]);
    expect(allOrNothing.stdout).toBe("");
});

test("--unsupported drops those directives and records why, leaving the rest of the run intact", async () => {
    const args = ["--slug", "s6", "--image", "i", "--base-image", "i", "--runtime", "# intentic:runtime --privileged --gpus=all"];
    // Independent invocations run concurrently (nothing depends on the others); every multi-spawn test follows this.
    const [honoured, unsupported, detached] = await Promise.all([
        runVerb(args, ""),
        // Attached: the value is a docker flag itself; a detached spelling would misparse it as one of ours.
        runVerb([...args, "--unsupported=--gpus=all"], ""),
        // Detached is refused outright, not silently ignored: an empty run command is a hard failure.
        runVerb([...args, "--unsupported", "--gpus=all"], ""),
    ]);

    // Same token appears in the overlay's provenance stamp (SANDBOX_OVERLAY_RUNTIME), recording what was asked.
    expect(honoured.stdout).toMatch(/ --gpus=all /u);
    expect(honoured.stdout).toContain("SANDBOX_GPU=all");

    expect(unsupported.stdout).not.toMatch(/ --gpus=all /u);
    expect(unsupported.stdout).toContain("SANDBOX_GPU=unsupported");
    // The privilege the nested engine needs isn't collateral damage; only the optional one comes off.
    expect(unsupported.stdout).toContain("--privileged");

    expect(detached.stdout).toBe("");
});

test("an unallowlisted runtime directive fails the whole verb: never a command minus a privilege", async () => {
    const { code, stdout, stderr } = await runVerb(
        ["--slug", "s3", "--image", "i", "--base-image", "i", "--runtime", "# intentic:runtime --cap-add=SYS_PTRACE"],
        "",
    );
    expect(code).not.toBe(0);
    expect(stdout).toBe("");
    // Named, so the refusal is the allowlist speaking, not some other crash that exits non-zero.
    expect(stderr).toContain("--cap-add=SYS_PTRACE");
});

// A value on the probe's env replaces what stdin carried and is re-emitted onto the container, which is what makes
// `sandbox reshape` a standing change (`seeded` holds the rest of the rules).
test("a seed on the probe's env replaces what the old container carried, and is re-emitted", async () => {
    const { stdout } = await runVerb(["--slug", "s7", "--image", "i", "--base-image", "i"], "SANDBOX_CPUS=2\0SANDBOX_RUNTIME=--privileged\0", {
        SANDBOX_CPUS: "1",
        SANDBOX_RUNTIME: "--privileged --gpus=all",
    });
    expect(stdout).toContain("--cpus 1");
    expect(stdout).not.toContain("SANDBOX_CPUS=2");
    expect(stdout).toContain("-e 'SANDBOX_RUNTIME=--privileged --gpus=all'");
    expect(stdout).toContain("--gpus=all");
});

// `--format compose` is the same run through the Compose renderer: the file plus the credentials for its `.env`, which
// the file names only as variables.
test("--format compose prints the Compose file and the .env it reads, credentials only in the latter", async () => {
    const token = "ict_live_0123456789abcdef0123456789abcdef";
    const recipe = Buffer.from("FROM img:base\n# intentic:runtime --privileged\nRUN echo $HOME\n", "utf8").toString("base64");
    const { stdout, code } = await runVerb(
        [
            "--slug",
            "s7",
            "--image",
            "img:new",
            "--base-image",
            "img:base",
            "--environment-hash",
            "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "--recipe-b64",
            recipe,
            "--at-rest-key",
            "./at-rest.key",
            "--host-platform",
            "linux",
            "--host-label",
            "z440",
            "--format",
            "compose",
        ],
        `CONNECT_TOKEN=${token}\0OWNER_EMAIL=a@b.c\0`,
    );
    expect(code).toBe(0);
    // SAFETY: the verb prints exactly this shape for --format compose; the assertions below read each field.
    const printed = JSON.parse(stdout) as { compose: string; env: Record<string, string>; envFile: string };
    expect(printed.compose).not.toContain(token);
    expect(printed.compose).toContain("CONNECT_TOKEN: ${CONNECT_TOKEN:?run the .env bootstrap first}");
    expect(printed.compose).toContain("privileged: true");
    expect(printed.compose).toContain("RUN echo $$HOME");
    expect(printed.compose).toContain(`- "./at-rest.key:/run/secrets/intentic-at-rest-key:ro"`);
    expect(printed.compose).toContain(`HOST_LABEL: "z440"`);
    expect(printed.compose).toContain("stop_grace_period: 30s");
    expect(printed.env["CONNECT_TOKEN"]).toBe(token);
    expect(printed.envFile).toContain(`CONNECT_TOKEN='${token}'`);
    const sandboxId = sandboxIdFromToken(token);
    expect(printed.env["LOCAL_PORT"]).toBe(sandboxId === undefined ? undefined : String(localDaemonPort(sandboxId)));
});

test("--format compose refuses a recipe without the hash that names the image built from it", async () => {
    const { code, stderr } = await runVerb(["--slug", "s7", "--image", "i", "--base-image", "i", "--recipe-b64", "RlJPTSBp", "--format", "compose"], "");
    expect(code).not.toBe(0);
    expect(stderr).toContain("--environment-hash");
});

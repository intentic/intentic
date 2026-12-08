import { isRecord } from "@intentic/base/escape";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    CI_FLEET_STATUS_COMMAND,
    CI_RUNNER_LOG_TAIL_DEFAULT,
    CI_RUNNER_LOG_TAIL_MAX,
    CiRunnerNameSchema,
    CiRunnerOpSchema,
    CiRunnerRegisterArgsSchema,
    CiRunnerRemoveArgsSchema,
} from "@intentic/sandbox-contract/schemas/ci-fleet";
import { type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { toJSONSchema, z } from "zod";
import { askFleet } from "../../../ci-fleet/client.js";
import { readFleet } from "../../../ci-fleet/fleet.js";
import { listDistros } from "../../../environments/wsl.js";
import { assertScope } from "../../policy.js";

/* THE SELF-HOSTED CI RUNNERS ON THIS COMPUTER (schemas/ci-fleet.ts), for the Pipelines view's Runners section and an
   agent fixing a runner the CI fix loop blamed: read here, as this account, and driven through the root fleet service
   (ci-fleet/fleet-service.ts), which alone may start a system unit or register a runner. Linux only: the runners are systemd
   units, and a Windows computer's are its WSL distro's (onWindowsSide, below). Every tool needs "Run commands", the switch
   a `systemctl` typed here would need. */

// What each ask of the service may take: a unit op waits on the runner's own 30-second shutdown, a registration
// downloads and configures a runner (ci-fleet/register.ts bounds its steps well inside this).
const OP_MS = 150_000;
const LOGS_MS = 45_000;
const REGISTER_MS = 10 * 60_000;

const linuxOnly = (): void => {
    if (process.platform !== "linux") {
        throw new Error("Self-hosted CI runners are read and driven on a Linux computer or a WSL distro (their units are systemd's): ask that side of this computer.");
    }
};

const guarded = (scopes: DeviceScopes): void => {
    assertScope(scopes, "shell");
    linuxOnly();
};

export const ciRunners = async (scopes: DeviceScopes): Promise<string> => {
    guarded(scopes);
    return JSON.stringify(await readFleet());
};

const said = async (request: Parameters<typeof askFleet>[0], timeoutMs: number, scopes: DeviceScopes): Promise<string> => {
    guarded(scopes);
    const answer = await askFleet(request, timeoutMs);
    return answer.said ?? answer.text ?? "";
};

const NAME = CiRunnerNameSchema.describe("The runner's name, from ci_runners.");

const linuxTools = (): McpTool<DeviceScopes>[] => [
    tool({
        name: "ci_runners",
        description:
            "The self-hosted GitHub Actions runners on this computer, as JSON: each runner's name, systemd unit, folder, account, what it is registered to, version, state (systemd's, or `not-installed` for a runner folder whose unit is gone), whether it is running a job (`busy`, `busySince`, `job`), whether it is held down on purpose (`held`: stopped from here, drained, or paused for a Windows smoke job) or draining; then the fleet service (`service`: running, installed, version, or why it is not answering), the shared cache sizes, the test-memory pool (`slots`) and the last keeper, janitor and host-prune passes. Reads systemd, the process table and the runners' own files; changes nothing. Linux only. Requires the 'Run commands' permission.",
        effect: "read",
        input: z.object({}),
        run: async (_args, scopes) => textResult(await ciRunners(scopes)),
    }),
    tool({
        name: "ci_runner_action",
        description:
            "Start, stop, drain or restart one runner on this computer, through its fleet service, by its name from ci_runners; answers with what was done, in a sentence. `stop` refuses a runner running a job; `drain` stops it the moment its job ends (at once when idle); `restart` is a drain then a start. A runner stopped or drained here stays down (the keeper leaves it) until a `start`. Needs the fleet service (`sudo intentic-machine ci-fleet install`). Requires the 'Run commands' permission.",
        effect: "write",
        input: z.object({ name: NAME, op: CiRunnerOpSchema.describe("start, stop, drain or restart.") }),
        run: async ({ name, op }, scopes) => textResult(await said({ verb: "unit", name, op }, OP_MS, scopes)),
    }),
    tool({
        name: "ci_runner_logs",
        description:
            "The end of one runner's journal on this computer (its listener: connecting, jobs taken and finished, updates, errors), by its name from ci_runners. Read-only. Needs the fleet service, which reads the system journal. Requires the 'Run commands' permission.",
        effect: "read",
        input: z.object({
            name: NAME,
            tail: z
                .int()
                .positive()
                .max(CI_RUNNER_LOG_TAIL_MAX)
                .optional()
                .describe(`How many lines from the end. Default ${CI_RUNNER_LOG_TAIL_DEFAULT}, maximum ${CI_RUNNER_LOG_TAIL_MAX}.`),
        }),
        run: async ({ name, tail }, scopes) => textResult(await said({ verb: "logs", name, tail: tail ?? CI_RUNNER_LOG_TAIL_DEFAULT }, LOGS_MS, scopes)),
    }),
    tool({
        name: "ci_runner_register",
        description:
            "Register a new self-hosted runner on this computer: the fleet service downloads the GitHub Actions runner release this computer's runners already run (else the newest), checks it against the SHA-256 its release notes publish, unpacks it into `<home>/actions-runner-<name>` as the runner's account (`user`, default the account most runners here run as), runs config.sh with `token` (a registration token GitHub minted for `url`, an hour's use; never stored) under `name` and `labels`, then installs and starts its unit. Refuses a name already used here. Requires the 'Run commands' permission.",
        effect: "write",
        input: CiRunnerRegisterArgsSchema,
        run: async (args, scopes) => textResult(await said({ verb: "register", args }, REGISTER_MS, scopes)),
    }),
    tool({
        name: "ci_runner_remove",
        description:
            "Remove a runner from this computer and from GitHub, by its name from ci_runners: refused while it runs a job (drain it first); its unit is stopped and uninstalled, config.sh removes its registration with `token` (a removal token GitHub minted for what it is registered to), and its folder goes into the fleet service's trash. Requires the 'Run commands' permission.",
        effect: "destructive",
        input: CiRunnerRemoveArgsSchema,
        run: async (args, scopes) => textResult(await said({ verb: "deregister", args }, OP_MS, scopes)),
    }),
];

const spokenList = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`);

/* ON A WINDOWS COMPUTER THE RUNNERS ARE A DISTRO'S (2026-12-08). Its runners are systemd units inside a WSL distro, and
   only that distro's own agent reads or drives them. The sandbox sends a ci_runner call to a Windows card's connected
   distro by itself (hosts/host-call-route.ts in _sandbox/sandbox), so the Windows side lists the tools with an `in` to
   pick one when several are connected, and answers one itself only when none of them is: with this computer's distros
   and the run_command that reads the same fleet through it. Before, it said "ask that side of this computer" to an agent
   none of whose tools could (6 calls in 5 conversations on omen in two weeks). */

const IN = z
    .string()
    .min(1)
    .describe('Which of this computer\'s WSL distros holds the runners, as "wsl:<distro>": needed only when more than one of them has its agent connected.');
const IN_JSON = (({ $schema: _dialect, ...schema }) => schema)(toJSONSchema(IN, { io: "input" }));
const InArgsSchema = z.looseObject({ in: IN.optional() });

const WINDOWS_NOTE =
    "On this Windows computer the runners live in a WSL distro: the sandbox sends the call to that distro's own agent, the one connected or the one `in` names.";

/** What the Windows side answers a ci_runner call that reached it: none of its distros' agents took it. Exported for its test. */
export const windowsRunnersAnswer = (name: string, distros: readonly string[] | undefined, named: string | undefined): string => {
    const asked = named === undefined ? "" : ` (in: "${named}")`;
    const where =
        `This is the Windows side of this computer, and ${name}${asked} reached it because none of its WSL distros has its agent connected to the sandbox: ` +
        "the runners are systemd units inside a distro, and only that distro's own agent answers the ci_runner tools.";
    if (distros === undefined) {
        return `${where} WSL did not list its distros here (wsl -l -q failed); with run_command and in: "wsl:<distro>", \`${CI_FLEET_STATUS_COMMAND}\` prints what ${name} would.`;
    }
    if (distros.length === 0) {
        return `${where} This computer has no WSL distro of its own (wsl -l -q), so there are no runners on it to read.`;
    }
    const first = distros[0] ?? "";
    const others = distros.length === 1 ? "" : ` (or another of them: ${spokenList(distros.slice(1))})`;
    return (
        `${where} This computer's distros are ${spokenList(distros)}. Read the runners through this side instead: run_command with ` +
        `in: "wsl:${first}"${others} and the command \`${CI_FLEET_STATUS_COMMAND}\` prints what ci_runners would. ` +
        "Starting, stopping or reading a runner's logs needs that distro's agent connected."
    );
};

// One runner tool as the Windows side lists it: the same arguments and an `in`, answered with where the runners are.
const onWindowsSide = (each: McpTool<DeviceScopes>): McpTool<DeviceScopes> => {
    const properties = isRecord(each.inputSchema["properties"]) ? each.inputSchema["properties"] : {};
    return {
        ...each,
        description: `${each.description} ${WINDOWS_NOTE}`,
        inputSchema: { ...each.inputSchema, properties: { ...properties, in: IN_JSON } },
        call: async (args, scopes) => {
            assertScope(scopes, "shell");
            throw new Error(windowsRunnersAnswer(each.name, await listDistros(), InArgsSchema.safeParse(args).data?.in));
        },
    };
};

/** The runner tools this computer lists: driven here on Linux, and on Windows the same ones taking an `in`, which the
 *  sandbox reads to send each to a distro. */
export const ciRunnerTools = (platform: NodeJS.Platform = process.platform): McpTool<DeviceScopes>[] =>
    platform === "win32" ? linuxTools().map(onWindowsSide) : linuxTools();

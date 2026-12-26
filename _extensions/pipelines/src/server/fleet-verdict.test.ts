import { type JobEvidence, jobVerdict, machineOf } from "./fleet-verdict.js";

/* Whose failure a failed job is. The wordings are GitHub's own, copied from runs on intentic/intentic and the runner's
   source. */

const LOST =
    "The self-hosted runner: radarsu-worker-3 lost communication with the server. Verify the machine is running and has a healthy network connection. Anything in your workflow that terminates the runner process, starves it for CPU/Memory, or blocks its network access can cause this error.";
const SHUTDOWN = "The runner has received a shutdown signal. This can happen when the runner service is stopped, or a manually started runner is canceled.";
const CANCELED = "The operation was canceled.";
const TIMED_OUT = "The job has exceeded the maximum execution time of 30m0s";
const NO_RUNNER = "The job was not acquired by Runner of type self-hosted even after multiple attempts";
const TESTS = { step: "Run pnpm test", steps: ["Run pnpm test"] };

it.each<["code" | "fleet" | "ambiguous", string, JobEvidence, string]>([
    ["fleet", "a runner that lost its connection, whatever its log reads", { annotations: [LOST, CANCELED] }, "FAIL src/a.test.ts > adds"],
    ["fleet", "a runner shut down under the job", { annotations: [SHUTDOWN] }, ""],
    ["fleet", "a cancel with no step of its own failing", { annotations: [CANCELED] }, ""],
    ["code", "a cancel after a step of its own failed", { ...TESTS, annotations: [CANCELED, "Process completed with exit code 1."] }, ""],
    ["fleet", "a job no runner took", { annotations: [NO_RUNNER], reason: "runner_unavailable" }, ""],
    // A timeout says "The operation was canceled." too.
    ["ambiguous", "a job past its time limit, cancelled", { annotations: [TIMED_OUT, CANCELED], reason: "timed_out" }, ""],
    ["ambiguous", "a job past its time limit, by the forge's word alone", { reason: "timed_out" }, ""],
    ["fleet", "the runner's own step", { step: "Set up job", steps: ["Set up job"] }, ""],
    ["fleet", "GitLab's word for a runner that failed", { reason: "runner_system_failure" }, ""],
    ["fleet", "a full disk under a step of the repository's", TESTS, "write /tmp/x: no space left on device"],
    [
        "fleet",
        "a Docker daemon that is gone",
        TESTS,
        "ERROR: Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
    ],
    ["fleet", "a registry that timed out", TESTS, "Put https://ghcr.io/v2/x/blobs/uploads: net/http: timeout awaiting response headers"],
    // A test's own output about a refused port or a 503 is the code's to answer for.
    [
        "code",
        "a failing test that prints network errors",
        TESTS,
        "FAIL src/api.test.ts\n  Error: connect ECONNREFUSED 127.0.0.1:4317\nexpected status 200, received 503 Service Unavailable",
    ],
    ["code", "nothing read of the job", {}, ""],
])("%s: %s", (kind, _, job, log) => {
    expect(jobVerdict(job, log).kind).toBe(kind);
});

it("reads the machine a runner is on off the job log's first lines", () => {
    expect(machineOf("Runner name: 'radarsu-worker-3'\nMachine name: 'omen'\n##[group]GITHUB_TOKEN Permissions")).toBe("omen");
    expect(machineOf("(log unavailable: 404)")).toBeUndefined();
});

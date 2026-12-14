import type { BackupProblemKind } from "./backup.js";
import { hostOfFailure, hostOfRemoteUrl, needsPullRequest, pushProblemKind, retriesByItself } from "./backup-problem.js";

// What git, a hook and the hosts actually print when a push does not go, read into the person's terms.

const rejected = (bracket: string): string => `To https://github.com/acme/site.git\n ! [rejected]        main -> main (${bracket})\nerror: failed to push some refs to 'https://github.com/acme/site.git'`;
const remoteRejected = (lines: string, bracket: string): string =>
    `${lines}\nTo https://github.com/acme/site.git\n ! [remote rejected] main -> main (${bracket})\nerror: failed to push some refs to 'https://github.com/acme/site.git'`;

test("the repository's own hook is the hook's verdict, whatever its output reads like", () => {
    const output = "tests: Could not resolve host: api.example.com\n1 failed\nerror: failed to push some refs to 'origin'";
    expect(pushProblemKind({ refusedBy: "hook", reason: "error: failed to push some refs to 'origin'", output })).toBe("hook");
});

test("a branch that takes changes only through a pull request is protected, on GitHub and GitLab alike", () => {
    const github = remoteRejected("remote: error: GH013: Repository rule violations found for refs/heads/main.\nremote: - Changes must be made through a pull request.", "push declined due to repository rule violations");
    expect(pushProblemKind({ refusedBy: "remote", output: github })).toBe("protected");
    const gitlab = remoteRejected("remote: GitLab: You are not allowed to push code to protected branches on this project.", "pre-receive hook declined");
    expect(pushProblemKind({ refusedBy: "remote", output: gitlab })).toBe("protected");
    expect(needsPullRequest({ reason: "! [remote rejected] main -> main (protected branch hook declined)", output: "" })).toBe(true);
    expect(needsPullRequest({ reason: "error: failed to push some refs", output: "1 test failed" })).toBe(false);
});

test("a file over the host's limit is too large", () => {
    const github = remoteRejected(
        "remote: error: Trace: 4a1e\nremote: error: See https://gh.io/lfs for more information.\nremote: error: File big.bin is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB\nremote: error: GH001: Large files detected.",
        "pre-receive hook declined",
    );
    expect(pushProblemKind({ refusedBy: "remote", output: github })).toBe("too-large");
    const gitlab = remoteRejected("remote: GitLab: You are attempting to check in one or more files which exceed the 100.0 MiB limit:", "pre-receive hook declined");
    expect(pushProblemKind({ refusedBy: "remote", output: gitlab })).toBe("too-large");
    expect(pushProblemKind({ output: "error: RPC failed; HTTP 413 curl 22 The requested URL returned error: 413\nfatal: the remote end hung up unexpectedly" })).toBe("too-large");
});

test("a credential the remote did not take is auth, over https and ssh", () => {
    expect(pushProblemKind({ refusedBy: "transport", reason: "fatal: Authentication failed for 'https://github.com/acme/site.git/'" })).toBe("auth");
    expect(pushProblemKind({ refusedBy: "transport", output: "fatal: could not read Username for 'https://github.com': terminal prompts disabled" })).toBe("auth");
    expect(
        pushProblemKind({
            refusedBy: "transport",
            output: "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights",
        }),
    ).toBe("auth");
    expect(
        pushProblemKind({
            refusedBy: "transport",
            output: "remote: Permission to acme/site.git denied to someone.\nfatal: unable to access 'https://github.com/acme/site.git/': The requested URL returned error: 403",
        }),
    ).toBe("auth");
});

test("a remote that moved on is remote-ahead", () => {
    expect(pushProblemKind({ refusedBy: "remote", output: rejected("fetch first") })).toBe("remote-ahead");
    expect(pushProblemKind({ refusedBy: "remote", output: rejected("non-fast-forward") })).toBe("remote-ahead");
    expect(pushProblemKind({ output: "hint: Updates were rejected because the tip of your current branch is behind" })).toBe("remote-ahead");
});

test("nothing answering is unreachable, and anything else is other", () => {
    expect(pushProblemKind({ refusedBy: "transport", reason: "fatal: unable to access 'https://github.com/acme/site.git/': Could not resolve host: github.com" })).toBe("unreachable");
    expect(pushProblemKind({ refusedBy: "transport", output: "ssh: connect to host github.com port 22: Connection timed out\nfatal: Could not read from remote repository." })).toBe(
        "unreachable",
    );
    expect(pushProblemKind({ refusedBy: "transport", reason: "fatal: 'origin' does not appear to be a git repository" })).toBe("other");
});

test("only the remote moving, the network and the unknown are retried by themselves", () => {
    const retried: readonly BackupProblemKind[] = ["remote-ahead", "unreachable", "other"];
    const waiting: readonly BackupProblemKind[] = ["hook", "auth", "protected", "too-large", "secret", "remote-clash"];
    expect(retried.every((kind) => retriesByItself(kind))).toBe(true);
    expect(waiting.some((kind) => retriesByItself(kind))).toBe(false);
});

test("the host an auth problem names comes from the remote's URL, else from what git printed", () => {
    expect(hostOfRemoteUrl("https://x-access-token:abc@github.com/acme/site.git")).toBe("github.com");
    expect(hostOfRemoteUrl("git@gitlab.example.org:acme/site.git")).toBe("gitlab.example.org");
    expect(hostOfRemoteUrl("ssh://git@Bitbucket.org:7999/acme/site.git")).toBe("bitbucket.org");
    expect(hostOfRemoteUrl("/srv/git/site.git")).toBeUndefined();
    expect(hostOfRemoteUrl("file:///srv/git/site.git")).toBeUndefined();
    expect(hostOfFailure({ reason: "fatal: Authentication failed for 'https://gitlab.com/acme/site.git/'" })).toBe("gitlab.com");
    expect(hostOfFailure({ output: "git@github.com: Permission denied (publickey)." })).toBe("github.com");
    expect(hostOfFailure({ reason: "anything" }, "https://github.com/acme/site.git")).toBe("github.com");
});

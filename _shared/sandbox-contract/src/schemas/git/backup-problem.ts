import type { BackupProblemKind } from "./backup.js";
import type { PushRefusal } from "./push-refusal.js";

// WHY A PUSH DID NOT GO, in the person's terms (schemas/git/backup.ts BackupProblemKind), read off what git, the
// repository's hook or the host printed. Pure, so the daemon's backup status (git/remote/backup/backup-status.ts) and the
// editor's Fix with agent briefs (models/changes/gitFixes.ts) read a refusal the same way. Only the kinds a push itself
// can meet: `remote-clash` is what following the remote met, and `secret` what the secret check held, never a push.

// A remote that takes changes on this branch only through a pull request: GitHub's rulesets (GH013) and protected
// branches (GH006), GitLab's protected branches. Nothing a retry changes, and nothing to work around.
const PULL_REQUEST_ONLY =
    /GH013|GH006|repository rule violations|protected branch|must be made through a pull request|not allowed to push code to protected branches/iu;

// A file over the host's limit: GitHub's GH001 (100 MB) and its Large File Storage hint, GitLab's push rule and its
// instance limit, Bitbucket's, and a body any HTTP front refused as too large.
const TOO_LARGE =
    /GH001|Large files detected|exceeds GitHub's file size limit|this exceeds the file size limit|exceed(?:s)? the (?:[\d.]+ ?[KMG]i?B )?(?:file size )?limit|exceeds the maximum (?:allowed )?file size|pack exceeds maximum allowed size|HTTP 413|Request Entity Too Large/iu;

// The remote did not take the credential, or none reached it. A private repository the credential cannot see answers
// "not found" on GitHub and GitLab alike, which is an account to connect far more often than a wrong address.
const AUTH =
    /Authentication failed|could not read Username|could not read Password|terminal prompts disabled|Permission denied \(publickey|Permission to \S+ denied|invalid credentials|Invalid username or password|HTTP Basic: Access denied|requested URL returned error: 40[13]|\b403 Forbidden\b|returned error: 403|Repository not found|you don't have permission to view it|Host key verification failed|Support for password authentication was removed/iu;

// The remote moved on since this branch last read it.
const REMOTE_AHEAD =
    /non-fast-forward|\(fetch first\)|tip of your current branch is behind|Updates were rejected because the remote contains work|rejected because the tip|\(stale info\)/iu;

// Nothing answered: the network, DNS, the host down, a proxy.
const UNREACHABLE =
    /Could not resolve host|Could not resolve hostname|Connection timed out|Connection refused|Failed to connect to|Network is unreachable|Operation timed out|Connection reset by peer|Couldn't connect to server|Temporary failure in name resolution|No route to host|The remote end hung up unexpectedly|HTTP 50[234]|returned error: 50[234]|SSL_ERROR_SYSCALL|gnutls_handshake\(\) failed/iu;

/** What a refused push said: git's one line, the end of its output, and who refused when push-run.ts could tell. */
export interface PushFailureText {
    readonly reason?: string | undefined;
    readonly output?: string | undefined;
    readonly refusedBy?: PushRefusal | undefined;
}

const textOf = (failure: PushFailureText): string => `${failure.reason ?? ""}\n${failure.output ?? ""}`;

/** Whether a refused push was refused by a rule that sends changes through a pull request. */
export const needsPullRequest = (run: PushFailureText): boolean => PULL_REQUEST_ONLY.test(textOf(run));

/**
 * The kind of problem a refused push met. The repository's own pre-push hook first: whatever it printed is its own
 * verdict, even when it reads like a network failure (a test that could not reach its server). Then what the host said
 * about the branch (a pull request only, a file too large), then the credential, the remote moving on, and the network;
 * anything else is `other`.
 */
export const pushProblemKind = (failure: PushFailureText): Exclude<BackupProblemKind, "remote-clash" | "secret"> => {
    if (failure.refusedBy === "hook") {
        return "hook";
    }
    const text = textOf(failure);
    if (PULL_REQUEST_ONLY.test(text)) {
        return "protected";
    }
    if (TOO_LARGE.test(text)) {
        return "too-large";
    }
    if (AUTH.test(text)) {
        return "auth";
    }
    if (REMOTE_AHEAD.test(text)) {
        return "remote-ahead";
    }
    if (UNREACHABLE.test(text)) {
        return "unreachable";
    }
    return "other";
};

/** Whether the daemon tries a problem of this kind again by itself, on a backoff and when following the remote brings something in. The rest wait for something to change. */
export const retriesByItself = (kind: BackupProblemKind): boolean => kind === "remote-ahead" || kind === "unreachable" || kind === "other";

// `https://user:token@github.com/o/r.git`, `ssh://git@host:22/o/r`, `git@github.com:o/r.git`; a local path has no host.
const URL_HOST = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]+)/iu;
const SCP_HOST = /^(?:[^@/:]+@)?([^:/]+):(?!\/\/)/u;

/** The host a remote URL names (`github.com`), or undefined for a local path or anything unreadable. */
export const hostOfRemoteUrl = (url: string): string | undefined => {
    const trimmed = url.trim();
    const host = URL_HOST.exec(trimmed)?.[1] ?? (trimmed.startsWith("/") || trimmed.startsWith(".") ? undefined : SCP_HOST.exec(trimmed)?.[1]);
    if (host === undefined || host === "" || /^file$/iu.test(host)) {
        return undefined;
    }
    return host.toLowerCase();
};

// The address git names in its own failure lines: `fatal: Authentication failed for 'https://github.com/o/r.git/'`,
// `fatal: unable to access 'https://…/': …`, `ssh: connect to host github.com port 22: …`.
const QUOTED_URL = /'([a-z][a-z0-9+.-]*:\/\/[^']+)'/iu;
const SSH_HOST = /ssh: connect to host (\S+) port/iu;
const AT_HOST = /\b[\w.-]+@([\w.-]+\.[a-z]{2,}): Permission denied/iu;

/** The host a refused push was talking to: the remote's URL when known, else the one its output names. */
export const hostOfFailure = (failure: PushFailureText, remoteUrl?: string): string | undefined => {
    const fromUrl = remoteUrl === undefined ? undefined : hostOfRemoteUrl(remoteUrl);
    if (fromUrl !== undefined) {
        return fromUrl;
    }
    const text = textOf(failure);
    const quoted = QUOTED_URL.exec(text)?.[1];
    return (quoted === undefined ? undefined : hostOfRemoteUrl(quoted)) ?? SSH_HOST.exec(text)?.[1]?.toLowerCase() ?? AT_HOST.exec(text)?.[1]?.toLowerCase();
};

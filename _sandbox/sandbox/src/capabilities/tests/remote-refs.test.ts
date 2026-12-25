import { WORKSPACE_ROOT } from "@intentic/constants";
import type { GitRunner } from "@intentic/base/git";
import { parseRemoteRefs, readRemoteRefs, RemoteRefsError } from "../remote-refs.js";

// What `git ls-remote --symref <url> HEAD refs/heads/* refs/tags/*` actually prints: the symref line, HEAD's own sha,
// two branches, a lightweight tag, and an annotated tag advertised twice.
const LS_REMOTE = [
    "ref: refs/heads/main\tHEAD",
    "0a75ceab7610febf29b6de3cdd7bf324a2c4dcd4\tHEAD",
    "0a75ceab7610febf29b6de3cdd7bf324a2c4dcd4\trefs/heads/main",
    "1111111111111111111111111111111111111111\trefs/heads/next",
    "2222222222222222222222222222222222222222\trefs/tags/v0.9.0",
    "fbcd64f90465af750c98b176e681917d3c0f464b\trefs/tags/v1.0.0",
    "3333333333333333333333333333333333333333\trefs/tags/v1.0.0^{}",
    "",
].join("\n");

describe(`parseRemoteRefs`, () => {
    test(`reads the default branch off the symref line, names every ref once, and an annotated tag by the commit it wraps`, () => {
        const { defaultBranch, refs } = parseRemoteRefs(LS_REMOTE);
        expect(defaultBranch).toBe("main");
        expect(refs.map((ref) => `${ref.kind} ${ref.name}`)).toEqual(["branch main", "branch next", "tag v0.9.0", "tag v1.0.0"]);
        expect(refs.find((ref) => ref.name === "v1.0.0")?.sha).toBe("3333333333333333333333333333333333333333");
    });
});

const refusing =
    (stderr: string): GitRunner =>
    () =>
        Promise.reject(Object.assign(new Error("git failed"), { stderr }));

describe(`readRemoteRefs`, () => {
    test(`refuses a non-http remote rather than letting git stop on a host-key prompt`, async () => {
        await expect(readRemoteRefs(WORKSPACE_ROOT, "git@github.com:owner/repo.git")).rejects.toThrow(RemoteRefsError);
    });

    test(`a token rides a header, never the URL, so it cannot land in a log or in git's error text`, async () => {
        let env: Readonly<Record<string, string>> | undefined;
        let asked: readonly string[] = [];
        const git: GitRunner = (_dir, args, passed) => {
            asked = args;
            env = passed;
            return Promise.resolve({ stdout: LS_REMOTE, stderr: "" });
        };
        await readRemoteRefs(WORKSPACE_ROOT, "https://github.com/owner/repo.git", "ghp_secret", git);
        expect(asked.join(" ")).not.toContain("ghp_secret");
        // `--heads` would filter the symref line out, and nothing can answer git asking a terminal.
        expect(asked).toEqual(expect.arrayContaining(["--symref", "HEAD"]));
        expect(asked).not.toContain("--heads");
        expect(env?.["GIT_TERMINAL_PROMPT"]).toBe("0");
        expect(env?.["GIT_CONFIG_KEY_0"]).toBe("http.extraheader");
        expect(env?.["GIT_CONFIG_VALUE_0"]).toContain(Buffer.from("x-access-token:ghp_secret").toString("base64"));
    });

    test(`a private repo asked for without a token says to add one`, async () => {
        const stderr = "fatal: could not read Username for 'https://github.com': terminal prompts disabled";
        await expect(readRemoteRefs(WORKSPACE_ROOT, "https://github.com/owner/repo.git", undefined, refusing(stderr))).rejects.toThrow(
            /private: add an access token/,
        );
    });

    // GitHub answers "not found" for a private repository a token cannot see, so with a card's token the answer names
    // the card: that is what the reader goes and fixes, not the address.
    test(`a repository a lending card cannot see, or that refuses its token, names the card`, async () => {
        const card = { id: "github-ada", provider: "github", host: "github.com" } as const;
        const unseen = "remote: Repository not found.\nfatal: repository 'https://github.com/owner/private.git/' not found";
        await expect(readRemoteRefs(WORKSPACE_ROOT, "https://github.com/owner/private.git", "ghp_x", refusing(unseen), card)).rejects.toThrow(
            `Could not read https://github.com/owner/private.git: your GitHub connection "github-ada" cannot see a repository at that address: if it is private, give that token read access to it, or paste another access token under Advanced.`,
        );
        const refused = "fatal: Authentication failed for 'https://github.com/owner/private.git/'";
        await expect(readRemoteRefs(WORKSPACE_ROOT, "https://github.com/owner/private.git", "ghp_x", refusing(refused), card)).rejects.toThrow(
            /refused the token of your GitHub connection "github-ada"/,
        );
    });
});

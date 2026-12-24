import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { credentialHostOf, pushNeedsPull, refusalSummary } from "./refusalSummary";

const push: PushRun = {
    status: `failed`,
    repo: `intentic`,
    command: `git push origin main`,
    exitCode: 1,
    output: `verify-push: typecheck failed; the push does not go\nerror: failed to push some refs to 'origin'`,
    reason: `error: failed to push some refs to 'origin'`,
    refusedBy: `hook`,
};

// A push refused for want of a sign-in names the host whose account fixes it; every other refusal names none.
test(`a push the remote refused for its credential names the host to connect, and no other refusal does`, () => {
    const refused: PushRun = {
        ...push,
        refusedBy: `transport`,
        reason: `fatal: Authentication failed for 'https://github.com/x/tabularium.git/'`,
        output: `remote: Invalid username or token.\nfatal: Authentication failed for 'https://github.com/x/tabularium.git/'`,
    };
    expect(credentialHostOf(refused)).toBe(`github`);
    expect(
        credentialHostOf({ ...refused, reason: `fatal: could not read Username for 'https://gitlab.com': terminal prompts disabled`, output: `` }),
    ).toBe(`gitlab`);
    expect(credentialHostOf(push)).toBeUndefined();
    expect(credentialHostOf({ ...refused, reason: `fatal: Could not read from remote repository.`, output: `` })).toBeUndefined();
    expect(credentialHostOf({ ...refused, reason: `fatal: Authentication failed for 'https://git.example.com/x.git/'`, output: `` })).toBeUndefined();
});

test(`access refusals lead to the account that needs write permission`, () => {
    const refused = { ...push, refusedBy: `transport` as const, reason: undefined };
    expect(credentialHostOf({ ...refused, output: `remote: Permission to acme/app.git denied to reader.\nfatal: unable to access 'https://github.com/acme/app.git/': The requested URL returned error: 403` })).toBe(`github`);
    expect(credentialHostOf({ ...refused, output: `git@github.com: Permission denied (publickey).` })).toBe(`github`);
    expect(credentialHostOf({ ...refused, output: `remote: HTTP Basic: Access denied\nfatal: Authentication failed for 'https://gitlab.com/acme/app.git/'` })).toBe(`gitlab`);
    expect(credentialHostOf({ ...refused, output: `remote: Repository not found.\nfatal: repository 'https://github.com/acme/gone.git/' not found` })).toBeUndefined();
});

test(`only rejected refs needing remote commits offer a pull before retry`, () => {
    const rejected = { ...push, refusedBy: `remote` as const, output: `` };
    expect(pushNeedsPull({ ...rejected, reason: `! [rejected] main -> main (fetch first)` })).toBe(true);
    expect(pushNeedsPull({ ...rejected, reason: `! [rejected] main -> main (non-fast-forward)` })).toBe(true);
    expect(pushNeedsPull({ ...rejected, refusedBy: undefined, output: `! [rejected] main -> main (fetch first)` })).toBe(true);
    expect(pushNeedsPull({ ...rejected, reason: `! [remote rejected] main -> main (protected branch hook declined)` })).toBe(false);
    expect(pushNeedsPull({ ...rejected, refusedBy: `hook`, output: `! [rejected] main -> main (fetch first)` })).toBe(false);
    expect(pushNeedsPull({ ...rejected, timedOut: true, output: `! [rejected] main -> main (fetch first)` })).toBe(false);
});

// A push that tried to bring the remote's newer commits in and could not: what stopped it, not git's "fetch first".
test(`a stopped push names the files, a few of them, and is not sent back to sync`, () => {
    const rejected = { ...push, refusedBy: `remote` as const, reason: `r`, output: `! [rejected] main -> main (fetch first)` };
    const clash = { ...rejected, stoppedBy: { kind: `clash` as const, paths: [`a.ts`, `b.ts`, `c.ts`, `d.ts`, `e.ts`] } };
    expect(refusalSummary(clash)).toBe(`couldn't go: the remote's new commits change the same lines as yours in a.ts, b.ts, c.ts, and 2 more files.`);
    expect(pushNeedsPull(clash)).toBe(false);
    const uncommitted = { ...rejected, stoppedBy: { kind: `uncommitted` as const, paths: [`a.ts`] } };
    expect(refusalSummary(uncommitted)).toBe(`couldn't go: the remote's new commits change files you haven't committed yet: a.ts.`);
    expect(pushNeedsPull(uncommitted)).toBe(false);
});

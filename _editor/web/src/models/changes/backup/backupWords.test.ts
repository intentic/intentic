import type { BackupProblem, BackupStatus, RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import { asksNothing, backupAction, backupLines } from "./backupWords";

const repo = (fields: Partial<RepoBackup> = {}): RepoBackup => ({
    repo: `shop`,
    state: `backed-up`,
    branch: `main`,
    remote: `origin`,
    upstream: `origin/main`,
    head: `0123456789abcdef0123456789abcdef01234567`,
    ahead: 0,
    behind: 0,
    destination: `branch`,
    ...fields,
});

const problem = (kind: BackupProblem[`kind`], fields: Partial<BackupProblem> = {}): BackupProblem => ({
    kind,
    reason: `! [rejected] main -> main (fetch first)`,
    command: `git push origin main`,
    output: `To github.com:acme/shop.git\n ! [rejected] main -> main (fetch first)\n`,
    since: 1,
    at: 2,
    ...fields,
});

const failing = (kind: BackupProblem[`kind`], fields: Partial<BackupProblem> = {}): RepoBackup =>
    repo({ state: `problem`, ahead: 2, problem: problem(kind, fields) });

const status = (repos: RepoBackup[], automatic = true): BackupStatus => ({ automatic, repos });

test(`every kind asks for its one action`, () => {
    // The ones only judgment settles go to an agent with the existing briefs.
    for (const kind of [`remote-ahead`, `remote-clash`, `hook`, `too-large`, `other`] as const) {
        const action = backupAction(failing(kind));
        expect(action?.kind).toBe(`fix`);
        expect(action?.kind === `fix` ? action.fix.repo : undefined).toBe(`shop`);
    }
    // A clash is brought level and pushed; a hook's refusal is the push brief, which keeps the command it ran.
    const clash = backupAction(failing(`remote-clash`));
    expect(clash?.kind === `fix` ? clash.fix.goal : ``).toContain(`Then push`);
    const hook = backupAction(failing(`hook`));
    expect(hook?.kind === `fix` ? hook.fix.command : undefined).toBe(`git push origin main`);

    expect(backupAction(failing(`auth`, { host: `github.com` }))).toEqual({ kind: `reconnect`, host: `github.com`, capability: `github` });
    expect(backupAction(failing(`auth`, { host: `git.example.com` }))).toEqual({ kind: `reconnect`, host: `git.example.com`, capability: undefined });
    expect(backupAction(failing(`protected`))).toEqual({ kind: `pull-request` });
    expect(backupAction(failing(`unreachable`))).toEqual({ kind: `retry` });
    expect(backupAction(repo({ state: `no-remote` }))).toEqual({ kind: `publish` });
    expect(backupAction(repo({ state: `manual`, ahead: 3 }))).toEqual({ kind: `back-up` });
    expect(backupAction(repo())).toBeUndefined();
    expect(backupAction(repo({ state: `waiting` }))).toBeUndefined();
});

test(`a secret lists its findings, lets go only up to the tip it was read at, and takes it out without force`, () => {
    const findings = [{ path: `.env`, line: 3, rule: `GitHub token`, commit: `abc1234` }];
    const action = backupAction(failing(`secret`, { findings }));
    if (action?.kind !== `secret`) {
        throw new Error(`expected the secret action, got ${action?.kind}`);
    }
    expect(action.findings).toEqual(findings);
    expect(action.through).toBe(`0123456789abcdef0123456789abcdef01234567`);
    expect(action.takeOut.facts).toEqual([`\`.env:3\` looks like a GitHub token (commit abc1234)`]);
    expect(action.takeOut.goal).toContain(`Never print the value, never force-push`);
    expect(action.takeOut.goal).toContain(`sandbox secret`);
    expect(action.takeOut.tree).toBe(`shared`);
    // Without the tip the status was read at, there is nothing safe to let through.
    const noTip = backupAction(repo({ state: `problem`, head: undefined, problem: problem(`secret`, { findings }) }));
    expect(noTip?.kind === `secret` ? noTip.through : `set`).toBeUndefined();
});

test(`a problem an agent was handed shows who is on it instead of a second press`, () => {
    expect(backupAction(failing(`hook`, { fixing: { conversation: `c-42`, at: 3 } }))).toEqual({ kind: `fixing`, conversation: `c-42` });
});

test(`the status says one line for every repository, or one per repository with a problem`, () => {
    expect(backupLines(undefined, `maker`, { clean: true })).toEqual([]);

    // The least-done repository speaks for all of them.
    const lines = backupLines(status([repo(), repo({ repo: `site`, state: `waiting` })]), `maker`, { clean: true });
    expect(lines.map((line) => [line.named, line.text])).toEqual([[false, `Backs up in a moment`]]);

    // A problem anywhere is said by itself, named, since "everything is backed up" would be untrue.
    const problems = backupLines(status([repo(), failing(`unreachable`)]), `maker`, { clean: true });
    expect(problems.map((line) => [line.repo, line.text, line.action?.kind])).toEqual([[`shop`, `Couldn't reach where backups go`, `retry`]]);

    // A problem a press already reports (a push somebody pressed) is not said twice.
    expect(backupLines(status([failing(`unreachable`)], false), `maker`, { clean: true, pressed: new Set([`shop`]) })).toEqual([]);

    // Nowhere to back up to is news only when no repository has anywhere.
    expect(backupLines(status([repo({ state: `no-remote` })]), `maker`, { clean: true })[0]?.action).toEqual({ kind: `publish` });
    expect(backupLines(status([repo(), repo({ repo: `notes`, state: `no-remote` })]), `maker`, { clean: true })[0]?.text).toBe(
        `Everything saved and backed up`,
    );

    // A sandbox that does not back up by itself leaves it to the Back up press, problems apart.
    expect(backupLines(status([repo({ state: `manual`, ahead: 2 })], false), `maker`, { clean: true })).toEqual([]);
    expect(backupLines(status([failing(`hook`)], false), `maker`, { clean: true })).toHaveLength(1);

    // The review link rides the line while backups go as a pull request.
    const pullRequest = { url: `https://github.com/acme/shop/pull/12`, number: 12, branch: `intentic/backup`, base: `main`, opened: true };
    const review = backupLines(status([repo({ destination: `pull-request`, pullRequest })]), `maker`, { clean: true });
    expect(review[0]?.pullRequest).toEqual(pullRequest);
});

test(`only backups that go by themselves ask nothing; a review to follow, a stop or a first backup is said`, () => {
    const pullRequest = { url: `https://github.com/acme/shop/pull/12`, number: 12, branch: `intentic/backup`, base: `main`, opened: true };
    const asked = (fields: Partial<RepoBackup>): boolean[] => backupLines(status([repo(fields)]), `maker`, { clean: true }).map((line) => !asksNothing(line));

    expect([asked({}), asked({ state: `waiting` }), asked({ state: `sending` })]).toEqual([[false], [false], [false]]);
    expect(asked({ destination: `pull-request`, pullRequest })).toEqual([true]);
    expect(asked({ state: `not-published` })).toEqual([true]);
    expect(asked({ state: `no-remote` })).toEqual([true]);
    // Stopped with no reason read yet is still stopped.
    expect(asked({ state: `problem` })).toEqual([true]);
});

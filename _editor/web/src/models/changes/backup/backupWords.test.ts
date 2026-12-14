import type { BackupProblem, BackupStatus, RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import { backupAction, backupLines, capabilityOfHost, problemDetails, problemSentence, repoLine, reviewLinkLabel, sendForReviewLabel } from "./backupWords";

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

test(`each problem kind reads as one plain sentence for a maker and in git's words for a developer`, () => {
    const remote = failing(`remote-ahead`);
    expect(problemSentence(remote, remote.problem!, `maker`)).toBe(`The online copy has newer changes, so this can't back up yet`);
    expect(problemSentence(remote, remote.problem!, `developer`)).toBe(`Push refused: origin/main has commits you don't have`);

    const clash = failing(`remote-clash`);
    expect(problemSentence(clash, clash.problem!, `developer`)).toBe(`origin/main and main change the same lines`);

    const auth = failing(`auth`, { host: `github.com` });
    expect(problemSentence(auth, auth.problem!, `maker`)).toBe(`github.com didn't accept the sign-in`);

    const big = failing(`too-large`, { paths: [`media/intro.mov`] });
    expect(problemSentence(big, big.problem!, `maker`)).toBe(`media/intro.mov is too big to back up`);
    const bigNoPath = failing(`too-large`);
    expect(problemSentence(bigNoPath, bigNoPath.problem!, `developer`)).toBe(`A file is over the host's size limit`);

    // A developer's sentence names the branch and the remote; a detached head with no remote still reads as a sentence.
    const bare = repo({ state: `problem`, branch: undefined, upstream: undefined, remote: undefined, problem: problem(`protected`) });
    expect(problemSentence(bare, bare.problem!, `developer`)).toBe(`this branch is protected: changes go through a pull request`);
    expect(problemSentence(bare, bare.problem!, `maker`)).toBe(`This project only takes changes after someone reviews them`);

    const kinds: BackupProblem[`kind`][] = [`remote-ahead`, `remote-clash`, `hook`, `auth`, `protected`, `too-large`, `secret`, `unreachable`, `other`];
    for (const kind of kinds) {
        const one = failing(kind);
        for (const audience of [`maker`, `developer`] as const) {
            const said = problemSentence(one, one.problem!, audience);
            expect(said).not.toContain(`workspace.backup`);
            expect(said.length).toBeGreaterThan(5);
        }
    }
});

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

test(`the state lines`, () => {
    expect(repoLine(repo(), `maker`)).toBe(`Everything saved and backed up`);
    expect(repoLine(repo(), `maker`, false)).toBe(`Saved versions are backed up`);
    expect(repoLine(repo(), `developer`)).toBe(`Everything committed and pushed`);
    expect(repoLine(repo({ state: `waiting` }), `maker`)).toBe(`Backs up in a moment`);
    expect(repoLine(repo({ state: `sending` }), `maker`)).toBe(`Backing up…`);
    expect(repoLine(repo({ state: `sending` }), `developer`)).toBe(`Pushing…`);
    expect(repoLine(repo({ state: `no-remote` }), `maker`)).toBe(`Not backed up anywhere yet`);
    expect(repoLine(repo({ state: `manual`, ahead: 3 }), `maker`)).toBe(`3 versions not backed up yet`);
    expect(repoLine(repo({ state: `manual`, ahead: 1 }), `developer`)).toBe(`1 commit not pushed`);
});

test(`the Save panel says one line for every repository, or one per repository with a problem`, () => {
    expect(backupLines(undefined, `maker`, { clean: true })).toEqual([]);

    // The least-done repository speaks for all of them.
    const lines = backupLines(status([repo(), repo({ repo: `site`, state: `waiting` })]), `maker`, { clean: true });
    expect(lines.map((line) => [line.repo, line.text])).toEqual([[undefined, `Backs up in a moment`]]);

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

test(`a maker reads review where a developer reads pull request`, () => {
    expect(sendForReviewLabel(`maker`)).toBe(`Send for review`);
    expect(sendForReviewLabel(`developer`)).toBe(`Send as a pull request`);

    const opened = { url: `https://github.com/acme/shop/pull/12`, number: 12, branch: `intentic/main`, base: `main`, opened: true };
    expect(reviewLinkLabel(opened, `maker`)).toBe(`Waiting for review (#12)`);
    expect(reviewLinkLabel(opened, `developer`)).toBe(`Pull request #12`);
    const { number: _unnumbered, ...unnumbered } = opened;
    expect(reviewLinkLabel(unnumbered, `maker`)).toBe(`Waiting for review`);
    expect(reviewLinkLabel(unnumbered, `developer`)).toBe(`Pull request from intentic/main`);
    const unopened = { ...unnumbered, url: `https://github.com/acme/shop/compare/main...intentic/main?expand=1`, opened: false };
    expect(reviewLinkLabel(unopened, `maker`)).toBe(`Ask for a review`);
    expect(reviewLinkLabel(unopened, `developer`)).toBe(`Open a pull request`);
});

test(`Details holds git's own words, and the host's capability is read off its name`, () => {
    expect(problemDetails(problem(`remote-ahead`))).toBe(
        `! [rejected] main -> main (fetch first)\n\n$ git push origin main\n\nTo github.com:acme/shop.git\n ! [rejected] main -> main (fetch first)`,
    );
    expect(capabilityOfHost(`github.com`)).toBe(`github`);
    expect(capabilityOfHost(`https://gitlab.com/acme`)).toBe(`gitlab`);
    expect(capabilityOfHost(`notgithub.company`)).toBeUndefined();
});

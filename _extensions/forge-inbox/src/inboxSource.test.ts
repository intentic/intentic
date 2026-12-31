import type { IntenticApi } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { bindHost } from "./host.js";
import { messages } from "./i18n.js";
import { findingOf, findingsOf } from "./inboxSource.js";
import { aBatch, anAgent, anAlert, anIssue, aPull, NOW, pullFacts } from "./item.testing.js";
import { manifest } from "./manifest.js";
import { fixBase, type Item, type RepoState } from "./wire.js";

/* The board's items as the Inbox's findings: whose move by the board's own rule, and its press only where the board's
   row would offer it. */

await registerExtensionMessages(extensionIdOf(manifest), messages);

const failing = pullFacts({ checks: `failure`, head: `feat/scrollback` });
const failingBump = pullFacts({ checks: `failure`, head: `dependabot/npm_and_yarn/vite-7.1.0` });
const holed = (over: Parameters<typeof anAlert>[0]) => aBatch({ kind: `dependabot`, alerts: [anAlert({ kind: `dependabot`, rule: `undici`, severity: `critical`, ...over })] });

test.each<[string, Item, string, string, boolean | undefined]>([
    [`somebody else's issue nobody is on`, anIssue(), `you`, `warning`, false],
    [`the reader's own`, anIssue({ own: true }), `you`, `info`, false],
    [`one an app opened`, anIssue({ bot: true }), `you`, `info`, false],
    [`one whose fix has landed`, anIssue({ agent: anAgent(`landed`) }), `you`, `info`, false],
    [`an issue its agent gave back`, anIssue({ agent: anAgent(`ended`) }), `you`, `warning`, true],
    [`an issue an agent works on`, anIssue({ agent: anAgent(`working`) }), `agent`, `info`, undefined],
    [`a pull request whose checks fail`, aPull({ lane: `checks`, pull: failing }), `you`, `warning`, true],
    [`a version bump that is green`, aPull(), `you`, `info`, undefined],
    [`one whose checks fail`, aPull({ lane: `checks`, pull: failingBump }), `you`, `info`, false],
    [`one told by its label alone`, aPull({ lane: `checks`, pull: failing, labels: [`dependencies`] }), `you`, `info`, false],
    [`one an agent gave up on`, aPull({ lane: `checks`, pull: failingBump, agent: anAgent(`ended`) }), `you`, `warning`, true],
    [`a pull request waiting on others`, aPull({ lane: `others` }), `others`, `info`, undefined],
    [`code scanning alerts`, aBatch({ alerts: [anAlert({ severity: `critical` })] }), `you`, `info`, false],
    [`a critical hole in what ships`, holed({}), `you`, `warning`, true],
    [`one only development has`, holed({ dev: true }), `you`, `info`, false],
    [`a lesser one`, holed({ severity: `high` }), `you`, `info`, false],
    [`alerts waiting for the next batch`, aBatch({ lane: `others`, actions: [], batchAt: NOW }), `others`, `info`, undefined],
    [`malware nobody is on`, aBatch({ kind: `malware` }), `you`, `danger`, true],
    [`malware an agent works on`, aBatch({ kind: `malware`, agent: anAgent(`working`) }), `agent`, `info`, undefined],
])(`%s: whose move, how loud, and the press`, (_, item, move, severity, loud) => {
    const finding = findingOf(item);
    expect<readonly unknown[]>([finding.move, finding.severity, finding.fix?.loud]).toEqual([move, severity, loud]);
});

test.each<[string, Item, string]>([
    [`a landed fix`, anIssue({ agent: anAgent(`landed`) }), `commit and push the fix to close it`],
    [`a landed fix of a batch of alerts`, aBatch({ agent: anAgent(`landed`) }), `commit and push the fix, and GitHub clears it`],
    [`a pushed fix whose issue is open`, anIssue({ fixedBy: { sha: `b`.repeat(40), subject: `fix`, pushed: true } }), `fixed in bbbbbbb: close it`],
])(`%s says the step that makes it leave`, (_, item, owes) => {
    expect(findingOf(item)).toMatchObject({ move: `you`, owes });
});

test(`an item nobody is on names the chat its agent would run in, as the sandbox is told of it, and one with an agent does not`, () => {
    const issue = anIssue();
    expect(findingOf(issue).startsAs).toBe(fixBase(issue.id));
    expect(findingOf(anIssue({ agent: anAgent(`ended`) })).startsAs).toBeUndefined();
});

test(`what is closed from here, and a failing run the Pipelines board shows, are left out`, () => {
    const items = [anIssue(), aPull({ lane: `pipelines` }), anIssue({ number: 9, lane: `closed` })];
    expect(findingsOf({ items, repos: [] }).map((finding) => finding.id)).toEqual([`intentic:issue:72`]);
});

test(`repositories nobody scans are one row between them, for a reader who may switch the alerts on`, () => {
    const repoOf = (repo: string, off?: RepoState[`off`]): RepoState => ({
        repo,
        host: `github`,
        project: `acme/${repo}`,
        url: `https://github.com/acme/${repo}`,
        truncated: false,
        off,
    });
    const repos = [
        repoOf(`web`, [`malware`, `dependabot`]),
        repoOf(`api`, [`malware`, `dependabot`, `code-scanning`]),
        repoOf(`docs`, [`code-scanning`]),
        repoOf(`shop`),
    ];
    const rowsFor = (tier: ReturnType<IntenticApi[`sandbox`][`tier`]>) => {
        bindHost(unstubbed<IntenticApi>(`host`, { sandbox: unstubbed<IntenticApi[`sandbox`]>(`sandbox`, { tier: () => tier }) }));
        return findingsOf({ items: [], repos }).map(({ title, move }) => [title, move]);
    };
    expect(rowsFor(`maintainer`)).toEqual([[`Dependabot alerts are off in 2 repositories.`, `you`]]);
    expect(rowsFor(`writer`)).toEqual([]);
});

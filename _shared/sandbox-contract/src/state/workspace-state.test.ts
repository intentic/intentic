import { HISTORY_ROOT, STATE_DIR } from "@intentic/constants";
import type { FileContribution } from "@intentic/extension-manifest";
import {
    BACKED_UP_STATE_PATHS,
    isAttachmentPath,
    isLockedWorkspacePath,
    isReportedManifest,
    isReviewableLockedPath,
    isUnversionedStatePath,
    LOCKED_STATE_ENTRIES,
    lockedWorkspaceEntry,
    PLAN_DOCUMENTS_DIR,
    SHARED_STATE_PATHS,
    STATE_GROUP_DIR,
    stateGroupOf,
    staleQueryKeys,
    VERSIONED_STATE_PATHS,
    WORKSPACE_STATE_FILES,
} from "./workspace-state.js";

// What an extension declares; literal here to avoid inverting the dependency on a real extension package.
const CONTRIBUTED: readonly FileContribution[] = [
    { path: `${STATE_DIR}/config/automations.json`, invalidates: [`automations`] },
    { path: `${STATE_DIR}/config/automations.json`, invalidates: [`automations`] },
    { path: `${STATE_DIR}/records/sessions/claude/plans/`, invalidates: [`plans`] },
];

const pathsWhere = (wrong: (file: (typeof WORKSPACE_STATE_FILES)[number]) => boolean): string[] =>
    WORKSPACE_STATE_FILES.filter(wrong).map((file) => file.path);

describe(`staleQueryKeys`, () => {
    it.each([
        [`a name family, through one prefix`, [`.intentic/config/environment.custom.Dockerfile`], [], [`environment`]],
        [`a directory of one file per entry`, [`.intentic/config/approvals/post-1.json`], [], [`approvals`]],
        [
            `two manifests sharing a key, once`,
            [`.intentic/config/capabilities.json`, `.intentic/config/environment.Dockerfile`],
            [],
            [`capabilities`, `extensions`, `environment`, `panels`, `manifests`],
        ],
        // Frequent enough writes to storm every query under a prefix-only match.
        [`churn nothing renders`, [`.intentic/local/cache/code-counts.db`, `src/main.ts`], [], []],
        [`a store's own temp file, mid-swap`, [`.intentic/config/.settings.json.42.7.tmp`], [], []],
        [`an extension's file while it is not running`, [`.intentic/config/automations.json`], [], []],
        [`an extension's file, a key claimed twice once`, [`.intentic/config/automations.json`], CONTRIBUTED, [`automations`]],
        // Unioned flat with the core table: a narrow extension entry still fires under an ignored core prefix.
        [`an extension's entry under a core one that is ignored`, [`.intentic/records/sessions/claude/plans/a.md`], CONTRIBUTED, [`plans`]],
        [`the rest of that ignored core entry`, [`.intentic/records/sessions/claude/projects/p/s.jsonl`], CONTRIBUTED, []],
    ])(`reads %s`, (_case, paths, contributed, keys) => {
        expect(staleQueryKeys(paths, contributed)).toEqual(keys);
    });
});

it(`reports a broken manifest the owner can repair, or the registry on the daemon's volume, and nothing else`, () => {
    const paths = [
        `.intentic/config/settings.json`,
        `.intentic\\config\\settings.json`,
        `${HISTORY_ROOT}/conversations.db`,
        `.intentic/records/loops.json`,
        // What `relative` gives the daemon for a manifest kept under /history.
        `../../history/settings.json`,
        `${HISTORY_ROOT}/state-journal.json`,
    ];
    expect(paths.map(isReportedManifest)).toEqual([true, true, true, false, false, false]);
});

// Whoever adds a store answers these questions once, here: a wrong answer tracks a credential in git, loses a turn's
// work in its worktree, or refetches every view on each write.
describe(`WORKSPACE_STATE_FILES`, () => {
    it(`states a reason for exactly the entries that invalidate nothing`, () => {
        expect(pathsWhere((file) => (file.invalidates.length === 0) !== /\S/.test(file.why ?? ``))).toEqual([]);
    });

    it(`has no entry that prefix-matches another, so one write can't be billed twice`, () => {
        // staleQueryKeys unions every match, unlike stateFileFor's longest one.
        expect(
            pathsWhere((file) => file.invalidates.length > 0 && WORKSPACE_STATE_FILES.some((other) => other !== file && other.path.startsWith(file.path))),
        ).toEqual([]);
    });

    it(`puts every entry physically inside its own group's folder`, () => {
        expect(pathsWhere((file) => !file.path.startsWith(`${STATE_GROUP_DIR[stateGroupOf(file)]}/`))).toEqual([]);
    });

    // stateGroupOf derives from three flags, sound only while this holds; `versioned` on a secret would also commit it.
    it(`tracks or searches only what travels, never a credential or an identity`, () => {
        expect(pathsWhere((file) => (file.versioned === true || file.authored === true) && file.portability !== `carry`)).toEqual([]);
    });

    it(`shares every untracked entry with an isolated turn, and no tracked one`, () => {
        const shared = (path: string): boolean => SHARED_STATE_PATHS.some((prefix) => path.startsWith(prefix));
        expect(pathsWhere((file) => shared(file.path) === (file.versioned === true))).toEqual([]);
        // A bind of anything but a directory could prefix-match a sibling.
        expect(SHARED_STATE_PATHS.filter((path) => !path.endsWith(`/`))).toEqual([]);
    });

    it(`backs up what a person wrote and what happened, never a credential or what admits a caller`, () => {
        const backedUp = new Set(BACKED_UP_STATE_PATHS);
        expect(pathsWhere((file) => file.portability === `secret` && backedUp.has(file.path))).toEqual([]);
        expect(
            [
                `.intentic/identity/control-tokens.json`,
                `.intentic/records/artifacts/`,
                `.intentic/local/browser/`,
                `.intentic/identity/owner.json`,
                `.intentic/config/roles.json`,
                `.intentic/records/artifacts/attachments/`,
            ].map((path) => backedUp.has(path)),
        ).toEqual([false, false, false, true, true, true]);
    });
});

// The lock the daemon enforces and the explorer draws, from one shared list. Either slash, and only at the root: a
// repo's own nested .intentic or .git is its project's content.
describe(`the locked paths`, () => {
    it.each([
        [`.intentic/config/capabilities.json`, `config/capabilities.json`],
        [`./.intentic/config/capabilities.json`, `config/capabilities.json`],
        [`.intentic\\secrets\\auth\\codex`, `secrets/auth`],
        [`.intentic/local/browser/Default/Cookies`, `local/browser`],
        [`.intentic/records/sessions`, `records/sessions`],
        [`.git/config`, `.git`],
        // The directory is exempt, not the word: a similarly-named sibling store is not.
        [`${PLAN_DOCUMENTS_DIR}-backup/x.md`, `records/sessions`],
        [`${PLAN_DOCUMENTS_DIR}/wiggly-spring.md`, undefined],
        [PLAN_DOCUMENTS_DIR, undefined],
        [`.intentic`, undefined],
        [`.intentic/config/settings.json`, undefined],
        [`myrepo/.git/config`, undefined],
        [`myrepo/.intentic/config/capabilities.json`, undefined],
        [`src/app.ts`, undefined],
    ])(`%s belongs to %s`, (path, entry) => {
        expect(lockedWorkspaceEntry(path)).toBe(entry);
        expect(isLockedWorkspacePath(path)).toBe(entry !== undefined);
    });

    // A new vault or key store declared without its lock is one the file API and every agent's explorer opens.
    it(`holds every secret and identity file, but the workspace's own id`, () => {
        const unlocked = pathsWhere((file) => /\/(?:secrets|identity)\//.test(file.path) && !isLockedWorkspacePath(file.path));
        expect(unlocked).toEqual([`.intentic/identity/workspace.json`]);
    });

    it(`every declared entry is one a path can resolve to`, () => {
        expect([...LOCKED_STATE_ENTRIES].filter((entry) => lockedWorkspaceEntry(`${STATE_DIR}/${entry}`) !== entry)).toEqual([]);
    });

    // Refusing to diff a locked entry the root repo tracks left Changes with a row that could not be opened.
    it(`lets a review diff the locked entry the root repo tracks, and nothing else`, () => {
        const reviewable = [...LOCKED_STATE_ENTRIES].filter((entry) => isReviewableLockedPath(`${STATE_DIR}/${entry}`));
        expect(reviewable).toEqual([`config/capabilities.json`]);
        expect(isReviewableLockedPath(`.\\.intentic\\config\\capabilities.json`)).toBe(true);
        expect(
            [`.intentic/config/settings.json`, `.git/config`, `myrepo/.intentic/config/capabilities.json`].filter(isReviewableLockedPath),
        ).toEqual([]);
    });
});

// What lets a git-reading reaction skip a batch: the daemon's own churn must not rescan every repo, while a tracked
// config file still has to.
it(`calls a path unversioned only under the root's own state dir, outside every tracked entry`, () => {
    const unversioned = [
        `.intentic/local/.privacy-log.json.55.3275.tmp`,
        `.\\.intentic\\local\\privacy-log.json`,
        // An unversioned file beside versioned ones in config is still invisible to git.
        `.intentic/config/docs/index.json`,
    ];
    const tracked = VERSIONED_STATE_PATHS.map((path) => (path.endsWith(`/`) ? `${path}nested/file.json` : path));
    expect(unversioned.filter(isUnversionedStatePath)).toEqual(unversioned);
    expect([...tracked, `README.md`, `.intentic`, `myrepo/.intentic/local/privacy-log.json`].filter(isUnversionedStatePath)).toEqual([]);
});

// The upload floor keys off this: a path that only looks like an attachment would let a collaborator write anywhere.
it(`calls a path an attachment only when it resolves inside the attachments folder`, () => {
    const dir = `.intentic/records/artifacts/attachments`;
    expect([`${dir}/u1/a.png`, `./${dir}/u1/../u2/a.png`].map(isAttachmentPath)).toEqual([true, true]);
    expect(
        [dir, `${dir}/../../../config/settings.json`, `../${dir}/a.png`, `/${dir}/a.png`, `C:\\${dir}\\a.png`, `src/${dir}/a.png`].map(isAttachmentPath),
    ).toEqual([false, false, false, false, false, false]);
});

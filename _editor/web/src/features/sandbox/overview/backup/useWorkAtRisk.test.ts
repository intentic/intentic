// A push that something stopped is work held here alone, already met: one attention row a repository, in the reader's
// words, leading to the Changes panel where its one press is.
import type { RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { backupItems } from "./useWorkAtRisk";

const BOX = `a1b2c3d4e5f6`;
activeSandboxId.value = BOX;

const stopped = (name: string, kind: `remote-clash` | `unreachable`): RepoBackup => ({
    repo: name,
    state: `problem`,
    ahead: 1,
    behind: 0,
    destination: `branch`,
    problem: { kind, reason: `refused`, since: 1, at: 2 },
});

it(`says one repository's problem without naming it, and leads to the Changes panel`, () => {
    const [row] = backupItems([stopped(`shop`, `unreachable`)], `maker`);
    expect(row).toEqual({
        icon: `cloud-upload`,
        tone: `warning`,
        message: `Not backed up: Couldn't reach where backups go`,
        to: insidePath(BOX, page.workspace(undefined, { query: { panel: `changes` } })),
        kind: `needs`,
    });
});

it(`names each repository when there are several, in git's words for a developer`, () => {
    expect(backupItems([stopped(`shop`, `unreachable`), stopped(`site`, `remote-clash`)], `developer`).map((item) => item.message)).toEqual([
        `shop not backed up: Couldn't reach the remote`,
        `site not backed up: the remote and this branch change the same lines`,
    ]);
});

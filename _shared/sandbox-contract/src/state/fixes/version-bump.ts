// A BRANCH THAT ONLY MOVES VERSIONS (2026-12-31): Dependabot's and Renovate's are named after them, and a repository's own
// workflow for it has a part of its branch's name say so (`engines/bump`, `bump/tools`). One that fails keeps nobody from
// anything: its base branch stays on the version that works, and the next run of what opened it tries again. So it is routine
// for a reader (InboxFinding `severity`), where another branch that fails is somebody's work standing still.
const BUMPS = /^(?:dependabot|renovate)\/|(?:^|\/)bump(?:\/|$)/u;

export const bumpsVersions = (branch: string): boolean => BUMPS.test(branch);

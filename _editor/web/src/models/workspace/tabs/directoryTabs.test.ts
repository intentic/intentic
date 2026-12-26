import type { ViewRegistration } from "@intentic/extension-api";
import type { ActiveExtension } from "../../../workbench/views/registry";
import { directoryTabs } from "./directoryTabs";

// The management panel is the only way in to a repository's git history, docs and dependencies, so which tabs it shows
// and which one it opens on is the whole affordance: a wrong order silently buries one.

const tab = (id: string, repo: string, surface: ViewRegistration[`surface`] = `directory`): ActiveExtension => ({
    owner: `builtin`,
    extension: { id, label: id, surface, detect: () => [], view: () => Promise.resolve({}) },
    activation: { key: repo, title: id, repo },
});

const ids = (tabs: readonly ActiveExtension[]): readonly string[] => tabs.map(({ extension }) => extension.id);

it(`shows this directory's own panels, Git first, unlisted ones last, and hides Git from a maker`, () => {
    // Detected in an arbitrary order: core views seed the registry before any extension activates.
    const detected = [
        tab(`acme.audit`, `shop`),
        tab(`documentation-repo`, `shop`),
        tab(`apps`, `intentic`),
        tab(`documentation`, `shop`, `rail`),
        tab(`git-history-repo`, `shop`),
    ];
    expect(ids(directoryTabs(detected, `shop`, false))).toEqual([`git-history-repo`, `documentation-repo`, `acme.audit`]);
    expect(ids(directoryTabs(detected, `shop`, true))).toEqual([`documentation-repo`, `acme.audit`]);
});

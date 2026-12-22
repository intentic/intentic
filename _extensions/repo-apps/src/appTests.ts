/* A repository's test projects in the two groups the Tests view lists: each `_apps/<name>`'s projects under that name,
   whether or not the daemon can start it (starting, stopping and previewing apps is the core Apps view's), and the rest,
   `_libs/*` and the repository's own root, as libraries. */

export interface GroupedTests {
    readonly apps: Map<string, string[]>;
    readonly libraries: string[];
}

export const groupTests = (projects: readonly string[], repo: string): GroupedTests => {
    const appsPrefix = `${repo}/_apps/`;
    const apps = new Map<string, string[]>();
    const libraries: string[] = [];
    for (const project of projects) {
        if (!project.startsWith(appsPrefix)) {
            libraries.push(project);
            continue;
        }
        const name = project.slice(appsPrefix.length).split(`/`)[0] ?? ``;
        apps.set(name, [...(apps.get(name) ?? []), project]);
    }
    return { apps, libraries };
};

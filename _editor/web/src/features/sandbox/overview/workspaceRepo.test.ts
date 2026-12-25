import { workspaceRepoOf } from "./workspaceRepo";

// Every spelling a remote is written in, down to the project it names and the page that opens it.
it.each([
    [`https://github.com/ada/notes.git`, `ada/notes`, `https://github.com/ada/notes`],
    [`git@github.com:ada/notes.git`, `ada/notes`, `https://github.com/ada/notes`],
    // Credentials and a port are not part of the project.
    [`ssh://git@gitlab.com:2222/team/shop-api.git`, `team/shop-api`, `https://gitlab.com/team/shop-api`],
    [`https://git.acme.internal/platform/tools.git`, `platform/tools`, `https://git.acme.internal/platform/tools`],
    [`  https://GitHub.com/ada/notes.GIT/  `, `ada/notes`, `https://github.com/ada/notes`],
    // Nothing to open: the address is its own label.
    [`/srv/git/workspace`, `/srv/git/workspace`, undefined],
    [`  file:///srv/git/workspace  `, `file:///srv/git/workspace`, undefined],
    [`https://github.com/`, `https://github.com/`, undefined],
])(`reads %s`, (remote, project, browseUrl) => {
    const repo = workspaceRepoOf(remote);
    expect([repo.project, repo.browseUrl]).toEqual([project, browseUrl]);
});

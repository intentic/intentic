import { repoNameFromUrl } from "./repoName";

// The name a clone lands under is derived, not asked for. The daemon refuses what can't be cloned and says why, so a bare
// host is not recognised here.
it.each([
    [`https://github.com/owner/my-app.git`, `my-app`],
    [`https://github.com/owner/my-app.GIT`, `my-app`],
    [`git@github.com:owner/my-app.git`, `my-app`],
    // The scp-style form's colon is the last separator here.
    [`git@host:my-app.git`, `my-app`],
    [`  https://github.com/owner/my-app.git///  `, `my-app`],
    [`https://github.com/owner/my.app.js.git`, `my.app.js`],
    [`///`, ``],
])(`names %s %p`, (url, name) => {
    expect(repoNameFromUrl(url)).toBe(name);
});

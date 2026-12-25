import { parseRemote } from "./remote-urls.js";

test.each([
    ["https://github.com/acme/web.git", "github.com", "acme/web"],
    ["https://gitlab.example.com/group/sub/app", "gitlab.example.com", "group/sub/app"],
    ["git@github.com:acme/web.git", "github.com", "acme/web"],
    ["ssh://git@gitlab.example.com:2222/group/app.git", "gitlab.example.com", "group/app"],
    ["https://user@github.com/Acme/Web", "github.com", "Acme/Web"],
])("%s is %s's %s", (url, host, project) => {
    expect(parseRemote(url)).toEqual({ host, project });
});

test.each(["/home/user/repos/web", "file:///home/user/repos/web", ""])("%p names no host", (url) => {
    expect(parseRemote(url)).toBeUndefined();
});

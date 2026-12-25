import { linksToTell } from "./sandbox-push.js";

// Which sandboxes a Passwords change is pushed to: the one a request came from, matched by address however its trailing
// slash is written, or every link when a new or changed entry may serve any of them.

const link = (sandboxUrl: string, id: string) => ({ sandboxUrl, id });

const LINKS = [link("https://alpha.intentic.dev", "a"), link("https://beta.intentic.dev/", "b")];

test("a request's answer goes to the sandbox that asked, slash or not; a saved entry to every link; an unlinked sandbox is told nothing", () => {
    const told = (sandbox: string | undefined) => linksToTell(LINKS, sandbox).map((held) => held.id);
    expect(told("https://beta.intentic.dev")).toEqual(["b"]);
    expect(told("https://alpha.intentic.dev/")).toEqual(["a"]);
    expect(told("https://gamma.intentic.dev")).toEqual([]);
    expect(told(undefined)).toEqual(["a", "b"]);
});

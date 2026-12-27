import { PUBLIC_DIR, STATE_DIR } from "@intentic/constants";
import { accessCovers, accessFence, accessFolder, accessFolderRefusal, accessFolders } from "./fence-paths.js";

// What an access may name. These refusals are load-bearing rather than cosmetic: an access's folders become the fence
// every file route refuses on, so they are the whole of what keeps a grant below maintainer out of the config that
// decides what agents may do.
describe("a folder as an access names it", () => {
    test("is an ordinary folder at any depth, written one way and once", () => {
        expect(accessFolderRefusal("support/")).toBeUndefined();
        expect(accessFolderRefusal("finance/reports/")).toBeUndefined();
        expect(accessFolders(["./web//", "web/", "web/a/../"])).toEqual(["web/"]);
        expect(accessFolder("web/support")).toBe("web/support/");
    });

    test("is never the workspace itself, nor anything outside it, however it is spelled", () => {
        for (const entry of ["/", "./", "support/../", "../etc/", "support/../../"]) {
            expect(accessFolderRefusal(entry), entry).toContain("inside the workspace");
            expect(accessFence([entry]), entry).toEqual([]);
        }
    });

    test("is never the sandbox's own configuration or its outbox, whose names other folders may begin with", () => {
        for (const folder of [STATE_DIR, `${STATE_DIR}/config`, `${STATE_DIR}/config/skills`, PUBLIC_DIR, `${PUBLIC_DIR}/site`]) {
            expect(accessFolderRefusal(`${folder}/`), folder).toContain("configuration");
        }
        expect(accessFolderRefusal("publications/")).toBeUndefined();
        expect(accessFolderRefusal("support/public-notes/")).toBeUndefined();
    });

    test("is told from an area id, which admits nothing and is refused in a grant", () => {
        expect(accessFence(["web"])).toEqual([]);
        expect(accessFence(["web", "docs/"])).toEqual(["docs"]);
        expect(accessFence(undefined)).toBeUndefined();
        expect(accessFolderRefusal("web")).toContain("names an area");
    });

    test("lies inside a folder above it, and what is no folder inside nothing but itself", () => {
        expect(accessCovers(["web/"], ["web/pages/", "web/"])).toBe(true);
        expect(accessCovers(["web/pages/"], ["web/"])).toBe(false);
        expect(accessCovers(undefined, undefined)).toBe(true);
        expect(accessCovers(["web/"], undefined)).toBe(false);
        expect(accessCovers(["web/"], ["finance"])).toBe(false);
        expect(accessCovers(["finance"], ["finance"])).toBe(true);
    });
});

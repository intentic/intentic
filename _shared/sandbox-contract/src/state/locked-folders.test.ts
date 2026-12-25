import { holdsLockedWorkspacePath } from "./locked-folders.js";
import { PLAN_DOCUMENTS_DIR } from "./workspace-state.js";

// Deleting or moving one of these folders would carry the locked entries inside it.
it(`holds the root state dir and every group in it, whichever slash, and nothing else`, () => {
    const holding = [
        `.intentic`,
        `./.intentic/`,
        `.intentic/config`,
        `.intentic/identity`,
        `.intentic/secrets`,
        `.intentic/records`,
        `.intentic\\local`,
    ];
    // Ordinary state, the locked entries themselves, and anyone else's .intentic.
    const free = [`.intentic/config/approvals`, PLAN_DOCUMENTS_DIR, `.intentic/secrets/auth`, `myrepo/.intentic`, `.git`, ``, `src`];
    expect([...holding, ...free].filter(holdsLockedWorkspacePath)).toEqual(holding);
});

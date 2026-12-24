import { LOCKED_STATE_ENTRIES, PLAN_DOCUMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import { STATE_DIR } from "@intentic/sandbox-contract";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { page, toInside } from "../../../../lib/routes/links";
import { lockedFile } from "../lockedFile";

// The sandbox a link is made in while no route names one (lib/routes/links.ts `here`).
activeSandboxId.value = `sb-1`;

it(`has a sentence of its own for every entry the contract locks, and an honest fallback for a path it does not`, () => {
    // A plan document lives under a locked folder and is not itself locked; reachable here only by a pasted link.
    const unknown = lockedFile(`${PLAN_DOCUMENTS_DIR}/wiggly-spring.md`);
    expect([unknown.subject, unknown.manage]).toEqual([`wiggly-spring.md`, undefined]);
    expect([...LOCKED_STATE_ENTRIES].filter((entry) => lockedFile(entry === `.git` ? entry : `${STATE_DIR}/${entry}`).holds === unknown.holds)).toEqual([]);
});

it(`names the locked folder the reader sees, not the leaf inside it, and the screen that owns it`, () => {
    const cookies = lockedFile(`${STATE_DIR}/local/browser/Default/Cookies`);
    expect([cookies.subject, cookies.manage?.to]).toEqual([`${STATE_DIR}/local/browser`, toInside(`sb-1`, page.browsers())]);
});

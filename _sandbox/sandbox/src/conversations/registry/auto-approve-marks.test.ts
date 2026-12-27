import { grantId, memoryGrants } from "../../grants/grants.js";
import { autoApproveMarks } from "./auto-approve-marks.js";

// The marks as cards wear them: read once, again on every yes given or taken back, and again on demand; a read that moved
// nothing publishes nothing.

const identities = new Map<string, { readonly startedBy?: string }>([
    ["parent", {}],
    ["child", { startedBy: "agent:parent" }],
]);
const entryOf = (id: string) => {
    const identity = identities.get(id);
    return identity === undefined ? undefined : { identity };
};

test("follows the grants: a mark reaches the conversations started under it, and only a moved read publishes", async () => {
    const grants = memoryGrants();
    let published = 0;
    const marks = autoApproveMarks(grants, entryOf, () => (published += 1));
    await marks.follow();
    expect(marks.of({ id: "child" })).toBeUndefined();
    expect(published).toBe(0);

    const mark = { kind: "auto-approve", conversationId: "parent", what: "" } as const;
    await grants.give(mark);
    await marks.reload();
    expect([marks.of({ id: "parent" }), marks.of({ id: "child" })]).toEqual(["own", "inherited"]);
    expect(published).toBe(1);

    // The same marks read again are no news.
    await marks.reload();
    await grants.give({ kind: "everything", conversationId: "child", what: "" });
    await marks.reload();
    expect(published).toBe(1);

    await grants.revoke(grantId(mark));
    await marks.reload();
    expect(marks.of({ id: "child" })).toBeUndefined();
    expect(published).toBe(2);
});

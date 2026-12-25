import {
    CI_FIX_PREFIX,
    CONVERSATION_ID,
    HOME_PREFIX,
    LAND_FIX_PREFIX,
    LINKED_PREFIX,
    LINK_CONVERSATION_PREFIX,
    ROUTE_CONVERSATION_PREFIX,
    looksDrawn,
    SUBAGENT_PREFIX,
    homeConversationId,
    isHomeConversationId,
    legacyCiFixConversationId,
    ciFixBase,
    ciFixConversationId,
    fixAttemptId,
    fixAttemptOf,
    isCiFixConversationId,
    fixAttemptsOf,
    latestFixAttempt,
    newConversationId,
    nextFixAttemptId,
} from "./conversation-ids.js";
import { CONVERSATION_WORDS } from "./conversation-words.js";
import { ConversationIdSchema } from "../schemas/agent.js";

// The id is also the branch, the worktree directory and the URL: what the guard refuses, no later turn could open.
// Repo names cover what a workspace can produce: nested dirs, dots, spaces, punctuation, a name slugging empty.
test("every drawn or derived id passes the conversation-id guard", () => {
    const drawn = Array.from({ length: 2_000 }, newConversationId);
    const repos = [`root`, `apps/web`, `my repo`, `.dotted`, `UPPER_Case`, `___`, `x`.repeat(80)];
    // The widest run id a forge mints among them.
    const derived = repos.flatMap((repo) =>
        [1, 99_999_999_999].flatMap((run) => [1, 99].map((attempt) => fixAttemptId(ciFixConversationId(repo, run), attempt))),
    );
    expect([...drawn, ...derived].filter((id) => !ConversationIdSchema.safeParse(id).success)).toEqual([]);
});

// A drawn id must never read as a derived one (`home-…`, `fix-…`, `sub-…`) or as a git ref. Every prefix a
// conversation id is minted under is listed, wherever it is minted: fix agents, home, subagents and links (this file's
// module), automation fires (`a-`), workflow steps (`wf-`), the public doors (`wc-` Visitor chat, `bug-` issue
// intake), extension update reviews (`upd-`) and the batch packs (`xt-`, `dg-`, `mt-`). Then the neighbours a
// drawn id would be mistaken for: a borrowed account (`lent-`) and a watch (`watch-k7mq` is its exact shape).
test("no word collides with a derived id's prefix or a git name", () => {
    const prefixes = [
        HOME_PREFIX,
        CI_FIX_PREFIX,
        LAND_FIX_PREFIX,
        SUBAGENT_PREFIX,
        LINK_CONVERSATION_PREFIX,
        ROUTE_CONVERSATION_PREFIX,
        LINKED_PREFIX,
        "a-",
        "wf-",
        "wc-",
        "bug-",
        "upd-",
        "xt-",
        "dg-",
        "mt-",
        "lent-",
        "watch-",
    ];
    const reserved = prefixes.map((prefix) => prefix.split("-")[0]);
    for (const word of [...reserved, "main", "master", "head", "fork", "branch", "merge", "patch", "tag"]) {
        expect(CONVERSATION_WORDS).not.toContain(word);
    }
});

test("a drawn id, new or old, looks drawn; a route or a derived id does not", () => {
    expect(looksDrawn(newConversationId())).toBe(true);
    expect(looksDrawn(`otter-kmpq`)).toBe(true);
    expect(looksDrawn(`keen-pine-tkjf`)).toBe(true);
    expect(looksDrawn(`git-view`)).toBe(false);
    expect(looksDrawn(`otter-km0q`)).toBe(false);
    expect(looksDrawn(ciFixConversationId(`web`, 42))).toBe(false);
    // A subagent's and a link's tails carry no digit about a third of the time, so the prefix must not hide them.
    for (const prefix of [SUBAGENT_PREFIX, LINK_CONVERSATION_PREFIX, ROUTE_CONVERSATION_PREFIX, LINKED_PREFIX]) {
        expect([`otter-kmpq`, `keen-pine-tkjf`, `view`].map((id) => looksDrawn(`${prefix}${id}`))).toEqual([true, true, false]);
    }
});

test("a CI fix id is the same string every time it is derived", () => {
    expect(ciFixConversationId(`web`, 4213)).toBe(`fix-web-391`);
    // The id the screenshot that asked for this carried, `ci-fix-intentic-42991360694-attempt5`, now reads:
    expect(fixAttemptId(ciFixConversationId(`intentic`, 42_991_360_694), 5)).toBe(`fix-intentic-jqzy27q_5`);
});

test("a fix agent is told apart by its id, whichever shape it was minted in", () => {
    expect(isCiFixConversationId(ciFixConversationId(`web`, 41))).toBe(true);
    expect(isCiFixConversationId(`ci-fix-intentic-42991360694-attempt5`)).toBe(true);
    // The gate CLI's own conversations, and a drawn id.
    expect(isCiFixConversationId(`ci-42991360694-1`)).toBe(false);
    expect(isCiFixConversationId(`otter-k7mq`)).toBe(false);
});

// Attempt 1 is the bare derived id, so every fix conversation minted before attempts existed reads as attempt 1.
test("the first attempt wears the failure's own id, later ones carry their number", () => {
    const base = ciFixConversationId(`web`, 41);
    expect(fixAttemptId(base, 1)).toBe(base);
    expect(fixAttemptId(base, 2)).toBe(`fix-web-15_2`);
    expect(fixAttemptOf(base, base)).toBe(1);
    expect(fixAttemptOf(base, `fix-web-15_2`)).toBe(2);
    expect(fixAttemptOf(base, `fix-web-15_12`)).toBe(12);
});

// Read base-relative on purpose: a base ends in a run id, so a neighbouring failure's id can start with this one.
test("another failure's id is not an attempt at this one", () => {
    const base = ciFixConversationId(`web`, 41);
    // Repo `web-15`, run 2: starts with the base and a dash, and is nobody's attempt.
    expect(fixAttemptOf(base, ciFixConversationId(`web-15`, 2))).toBeUndefined();
    expect(fixAttemptOf(base, ciFixConversationId(`web`, 41 * 36))).toBeUndefined();
    expect(fixAttemptOf(base, `swift-otter-k9m2`)).toBeUndefined();
    // One spelling per attempt.
    expect(fixAttemptOf(base, `fix-web-15_1`)).toBeUndefined();
    expect(fixAttemptOf(base, `fix-web-15_02`)).toBeUndefined();
    expect(fixAttemptOf(base, `fix-web-15_`)).toBeUndefined();
});

test("attempts are read off the roster, earliest first, and the newest is the live answer", () => {
    const base = ciFixConversationId(`intentic`, 7);
    const roster = [{ id: `swift-otter-k9m2` }, { id: fixAttemptId(base, 3) }, { id: base }, { id: ciFixConversationId(`intentic`, 8) }];
    expect(fixAttemptsOf(base, roster).map((entry) => entry.attempt)).toEqual([1, 3]);
    expect(latestFixAttempt(base, roster)?.agent.id).toBe(fixAttemptId(base, 3));
    expect(latestFixAttempt(base, [])).toBeUndefined();
});

// The archive counts: a start-over files the last attempt away, and re-minting its number would un-archive it.
test("the next attempt is numbered past every known one, archived included", () => {
    const base = ciFixConversationId(`web`, 41);
    expect(nextFixAttemptId(base, [])).toBe(base);
    expect(nextFixAttemptId(base, [base])).toBe(`fix-web-15_2`);
    expect(nextFixAttemptId(base, [`fix-web-15_3`, `swift-otter-k9m2`])).toBe(`fix-web-15_4`);
    expect(nextFixAttemptId(base, [ciFixConversationId(`web-15`, 2)])).toBe(base);
});

// Fix agents minted before the ids were shortened (2026-11-12) still answer their failures: the board found none of them
// after the change, and offered Fix with agent beside a failure two agents had already worked.
test("a run fixed before the ids were shortened keeps its own family", () => {
    const legacy = legacyCiFixConversationId(`intentic`, 43_301_660_752);
    expect(legacy).toBe(`ci-fix-intentic-43301660752`);
    expect(fixAttemptOf(legacy, `ci-fix-intentic-43301660752-attempt2`)).toBe(2);
    // An attempt minted after the change, on the family the legacy base began.
    expect(fixAttemptOf(legacy, fixAttemptId(legacy, 3))).toBe(3);
    expect(latestFixAttempt(legacy, [{ id: legacy }, { id: `ci-fix-intentic-43301660752-attempt2` }])?.attempt).toBe(2);
    expect(ciFixBase(`intentic`, 43_301_660_752, [`ci-fix-intentic-43301660752-attempt2`])).toBe(legacy);
    expect(ciFixBase(`intentic`, 43_301_660_752, [`swift-otter-k9m2`])).toBe(ciFixConversationId(`intentic`, 43_301_660_752));
});

test("the legacy attempt mark is read only on the bases that once carried it", () => {
    const base = ciFixConversationId(`web`, 41);
    expect(fixAttemptOf(base, `${base}-attempt2`)).toBeUndefined();
    // Another legacy run's id is no attempt: `-attempt` never follows a decimal run id inside a base.
    expect(fixAttemptOf(legacyCiFixConversationId(`web`, 41), legacyCiFixConversationId(`web-41`, 2))).toBeUndefined();
});

// One home conversation per member, derived from who they are: the same in every browser and in the daemon, whatever the
// email's case, a valid conversation id, and never the email itself.
test("a home conversation id is its member's alone, stable and folded, and says nothing of the address", () => {
    const ada = homeConversationId("ada@example.com");
    expect(homeConversationId(" Ada@Example.COM ")).toBe(ada);
    expect(homeConversationId("bob@example.com")).not.toBe(ada);
    expect(CONVERSATION_ID.test(ada)).toBe(true);
    expect(isHomeConversationId(ada)).toBe(true);
    expect(isHomeConversationId(newConversationId())).toBe(false);
    expect(ada).not.toContain("ada");
});

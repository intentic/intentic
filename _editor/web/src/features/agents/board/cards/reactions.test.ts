import type { AgentReaction } from "@intentic/sandbox-contract/schemas/agents";
import { reactionChips, withPress } from "./reactions";

const bob = { email: `bob@example.com`, name: `Bob`, at: 1_000 };
const cleo = { email: `cleo@example.com`, at: 1_001 };
// The same person reaches a sandbox capitalized from one sign-in and lowercase from another; a chip that then failed to
// light is a chip they would press a second time.
const me = { email: `ada@example.com`, at: 5_000 };
const meElsewhere = { email: `Ada@Example.com`, name: `Ada`, at: 2_000 };
const mark = (emoji: string, ...by: AgentReaction[`by`]): AgentReaction => ({ emoji, by });

it(`counts everyone behind a mark and names them, the reader as "you" whatever case their address came in`, () => {
    const reader = { me: me.email, you: `you` };
    expect(reactionChips([mark(`👍`, bob, meElsewhere), mark(`🎉`, cleo)], reader)).toEqual([
        { emoji: `👍`, count: 2, mine: true, who: `Bob, you` },
        { emoji: `🎉`, count: 1, mine: false, who: `cleo@example.com` },
    ]);
    // Nobody signed in yet: the chips still count, they just belong to nobody.
    expect(reactionChips([mark(`👍`, meElsewhere)], { me: undefined, you: `you` })[0]).toMatchObject({ mine: false, who: `Ada` });
    const crowd = Array.from({ length: 30 }, (_, at) => ({ email: `p${at}@example.com`, name: `P${at}`, at }));
    expect(reactionChips([mark(`👍`, ...crowd)], reader)[0]).toMatchObject({ count: 30, who: expect.stringMatching(/ \+6$/) });
});

// Drawn on the press, before the daemon's answer: it must read exactly as that answer will.
it.each<[string, AgentReaction[] | undefined, { emoji: string; on: boolean }, AgentReaction[]]>([
    [`joins a mark somebody already wears, after them`, [mark(`👍`, bob)], { emoji: `👍`, on: true }, [mark(`👍`, bob, me)]],
    [`opens a chip of its own at the end for a mark nobody wore`, [mark(`👍`, bob)], { emoji: `🚀`, on: true }, [mark(`👍`, bob), mark(`🚀`, me)]],
    [`marks a card nobody had marked`, undefined, { emoji: `🚀`, on: true }, [mark(`🚀`, me)]],
    [`leaves the others wearing a mark it takes off`, [mark(`👍`, bob, meElsewhere)], { emoji: `👍`, on: false }, [mark(`👍`, bob)]],
    [`takes the chip away with its last wearer`, [mark(`👍`, me), mark(`🚀`, bob)], { emoji: `👍`, on: false }, [mark(`🚀`, bob)]],
    // A second window caught up first.
    [`never wears one twice`, [mark(`👍`, meElsewhere)], { emoji: `👍`, on: true }, [mark(`👍`, meElsewhere)]],
])(`a press %s`, (_what, marks, press, after) => {
    expect(withPress(marks, press, me)).toEqual(after);
});

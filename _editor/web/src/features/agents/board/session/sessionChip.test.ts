import { bareBranch } from "../../../../models/fleet/presses/agentMenu";
import { shortBranch } from "./sessionChip";

it.each([
    [`agent/otter-k7mq`, `otter-k7mq`],
    [`agent/sub-walnut-h87h`, `sub-walnut-h87h`],
    // Cut in the middle: the head says what it is for and the tail is what makes it unique, a fix agent's attempt included.
    [`agent/fix-intentic-jqzy27q_5`, `fix-inte…zy27q_5`],
    [`agent/ci-fix-32458072655-mt2mi4z21`, `ci-fix-3…2mi4z21`],
    [`main`, `main`],
])(`draws %s as %s, and copies it whole`, (branch, drawn) => {
    expect(shortBranch(branch)).toBe(drawn);
    // The one that gets pasted: the conversation id every tool takes.
    expect(bareBranch(branch)).toBe(branch.replace(`agent/`, ``));
});

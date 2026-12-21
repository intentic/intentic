import { STARTER_REPO } from "@intentic/sandbox-contract/state/starter";
import { t } from "@intentic/ui/i18n";
import { buildIdeas, buildPrompt } from "./buildIdeas";
import { holdStarters, startersFor, startersOnBoard } from "./starters";

// Pins which first tasks a workspace earns, in which order, and that a chat beside a board does not offer them twice.

const build = buildIdeas().map((idea) => ({ label: idea.label, prompt: buildPrompt(idea.idea) }));
const explain = { label: t(`agents.agentsView.explainCodebase`), prompt: t(`agents.agentsView.explainCodebaseWhatDoes`) };
const improve = { label: t(`agents.agentsView.findSomethingToImprove`), prompt: t(`agents.agentsView.suggestThreeSmallSafe`) };
const review = { label: t(`agents.agentsView.reviewMyChanges`), prompt: t(`agents.agentsView.reviewMyUncommittedChanges`) };

it(`offers only building something on a workspace with nothing to point an agent at`, () => {
    expect(startersFor({ repos: [], changes: 0 })).toEqual(build);
});

it(`counts the site a new sandbox is seeded with as nothing, until somebody changed it`, () => {
    expect(startersFor({ repos: [STARTER_REPO], changes: 0 })).toEqual(build);
    expect(startersFor({ repos: [STARTER_REPO], changes: 1 })).toEqual([review, explain, improve]);
    expect(startersFor({ repos: [STARTER_REPO, `shop`], changes: 0 })).toEqual([explain, improve]);
});

it(`offers understanding, then a small change, once there is a repository`, () => {
    expect(startersFor({ repos: [`shop`], changes: 0 })).toEqual([explain, improve]);
});

it(`leads with the uncommitted work when there is some, repository or not`, () => {
    expect(startersFor({ repos: [], changes: 2 })).toEqual([review, explain, improve]);
    expect(startersFor({ repos: [`shop`, `api`], changes: 1 })).toEqual([review, explain, improve]);
});

it(`knows whether a board is offering them, for as long as one is`, () => {
    const [first, second] = [holdStarters(), holdStarters()];
    first();
    expect(startersOnBoard.value).toBe(true);
    second();
    expect(startersOnBoard.value).toBe(false);
});

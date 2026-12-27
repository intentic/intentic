import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { ref } from "vue";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../../testing/fleetAgent";
import type { LaneGroup } from "../view/laneGroups";
import { type CardSetup, cardSays, laneUsual, stackSays, useLaneUsual } from "./laneUsual";

const setup = (model: string, who?: string, provider: AgentProvider = `claude`): CardSetup => ({
    model: { label: model, provider, model },
    login: who === undefined ? undefined : { provider, badge: { icon: `user`, label: who, hint: { title: who } } },
});
const times = (count: number, of: CardSetup): CardSetup[] => Array.from({ length: count }, () => of);
const names = (usual: ReturnType<typeof laneUsual>): (string | undefined)[] => [usual?.model?.label, usual?.login?.badge.label];
const said = (card: CardSetup, usual: ReturnType<typeof laneUsual>): string => {
    const says = cardSays(card, usual);
    return [says.model ? card.model.label : ``, says.login ? (card.login?.badge.label ?? ``) : ``].filter((word) => word !== ``).join(` `);
};

const ada = setup(`Opus`, `ada`);
const bob = setup(`Opus`, `bob`);
const nameless = setup(`Opus`);
const other = setup(`Gemini`, undefined, `gemini`);

it(`says for a lane only what more than half its cards share, each fact by itself, from three cards on`, () => {
    expect(names(laneUsual([...times(6, ada), bob], undefined))).toEqual([`Opus`, `ada`]);
    expect(names(laneUsual([ada, ada, bob, bob, other], undefined))).toEqual([`Opus`, undefined]);
    expect(laneUsual([ada, bob, other, other], undefined)).toBeUndefined();
    expect(laneUsual(times(2, ada), undefined)).toBeUndefined();
});

it(`keeps what it says until another is the most or fewer than half share it, and stays the same object meanwhile`, () => {
    const usual = laneUsual(times(3, ada), undefined);
    expect(laneUsual([ada, ada, bob, bob], usual)).toBe(usual);
    expect(laneUsual(times(2, ada), usual)).toBe(usual);
    expect(names(laneUsual([ada, bob, bob], usual))).toEqual([`Opus`, `bob`]);
    expect(laneUsual([ada], usual)).toBeUndefined();
});

it(`leaves a card silent only where it runs on what the header says`, () => {
    const usual = laneUsual(times(3, ada), undefined);
    expect([ada, bob, other, setup(`Sonnet`, `ada`), nameless].map((card) => said(card, usual))).toEqual([``, `bob`, `Gemini`, `Sonnet`, `Opus`]);
    // The same name at another provider is another account.
    expect(said(setup(`Gemini`, `ada`, `gemini`), usual)).toBe(`Gemini ada`);
    expect([ada, nameless].map((card) => said(card, undefined))).toEqual([`Opus ada`, `Opus`]);
    const modelOnly = laneUsual([ada, bob, setup(`Opus`, `cy`)], undefined);
    expect([ada, nameless, other].map((card) => said(card, modelOnly))).toEqual([`ada`, ``, `Gemini`]);
});

it(`has an automation's card name what is not the header's, and nothing under a header that says nothing`, () => {
    const usual = laneUsual(times(3, ada), undefined);
    expect([ada, bob, other, nameless].map((card) => stackSays(card, usual))).toEqual([undefined, `login`, `model`, `model`]);
    expect(stackSays(other, undefined)).toBeUndefined();
});

// What a lane says is read off the cards that would say it: a routine's row, an automation's card and a private one do not.
it(`reads a lane by the cards of its own order that draw what they run on`, () => {
    const opus = { model: `claude-opus-5-6` } as const;
    const gemini = { provider: `gemini`, model: `gemini-helium` } as const;
    const group = (key: LaneGroup["key"], headed: boolean, cards: FleetAgent[]): LaneGroup => ({ key, headed, cards, shown: cards, folded: false, goesAt: 0 });
    const own = [`a`, `b`, `c`].map((id) => fleetAgent(id, opus));
    const quiet = [`x1`, `x2`, `x3`].map((id) => fleetAgent(id, gemini));
    const sealed = [`p1`, `p2`, `p3`].map((id) => fleetAgent(id, { ...gemini, seal: { sealed: true } as FleetAgent["seal"] }));
    const drawn = ref(true);
    const usualIn = useLaneUsual({
        groupsFor: (lane) => (lane === `finished` ? [group(`lane`, false, [...own, ...quiet, ...sealed]), group(`routines`, true, quiet)] : []),
        said: () => drawn.value,
        stacked: (agent) => quiet.some(({ id }) => id === agent.id),
        me: () => undefined,
    });
    expect([usualIn(`finished`)?.model?.model, usualIn(`active`)]).toEqual([`claude-opus-5-6`, undefined]);
    drawn.value = false;
    expect(usualIn(`finished`)).toBeUndefined();
});

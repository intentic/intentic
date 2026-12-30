import { AUTO_PROVIDER } from "../accounts/modelPickerState";
import type { SessionRef } from "../run/turnRequest";
import { accountOf, type HeldPick, type PickAction, type PickWorld, reduceSelection, type Selection, type SentTurn, sentModelOf, UNPICKED } from "./selectionReducer";

// Pins every pick as a value in and a value out: what each one does to the selection, what it asks of the world, and
// which it refuses, against a world that is only the facts a pick reads.

const WORLD: PickWorld = {
    streaming: false,
    generating: false,
    unspent: false,
    session: undefined,
    local: true,
    rememberedModel: (provider) => `${provider}-model`,
    // Codex was last picked on the Claude Code loop; every other provider on its own.
    rememberedHarness: (provider) => (provider === `codex` ? `claude-code` : `native`),
    // Every loop here is signed in, so a turn runs on the loop it was asked for on.
    runningHarness: (_provider, harness) => harness,
    defaults: () => ({ provider: `claude`, picked: undefined, harness: `native`, effort: `high`, thinking: true, auto: false }),
    // An Anthropic key is filed under Claude, whose catalog spells Opus 5.5 with its date.
    modelOnKeySignIn: (from, to, model) => (from === `endpoint/anthropic` && to === `claude` && model === `claude-opus-5-5` ? `claude-opus-5-5-20261201` : undefined),
};
const AUTO_PICK = { provider: AUTO_PROVIDER, value: `` };
const LIVE: PickWorld = { ...WORLD, streaming: true, generating: true };
// A turn parked on a card: live, and not generating.
const PARKED: PickWorld = { ...WORLD, streaming: true };

const SEEDED: Selection = reduceSelection(UNPICKED, { kind: `seed` }, WORLD).selection;
// A chat that has sent a turn on Claude's remembered model.
const SENT_ON_CLAUDE: SentTurn = { provider: `claude`, harness: `native`, account: undefined, model: `claude-model`, over: undefined };
const SENT: Selection = { ...SEEDED, sent: SENT_ON_CLAUDE };
const CLAUDE_SESSION: SessionRef = { id: `s-1`, provider: `claude`, account: `claude-account`, harness: `native` };

describe(`seeding`, () => {
    it(`is born owing the pick back when the reader's last provider could not run here`, () => {
        const world: PickWorld = { ...WORLD, defaults: () => ({ ...WORLD.defaults(), picked: `codex` }) };

        expect(reduceSelection(UNPICKED, { kind: `seed` }, world).selection.movedFrom).toEqual({ provider: `codex`, value: `codex-model` });
    });
});

describe(`the provider`, () => {
    it(`switches on the reader's pick, re-scoping to the new provider, forgetting the old one's debt, and cutting the segment`, () => {
        expect(reduceSelection({ ...SENT, displacedModel: `sonnet` }, { kind: `selectProvider`, provider: `codex` }, WORLD)).toEqual({
            selection: {
                ...SENT,
                provider: `codex`,
                // Another provider starts on auto: an account never crosses providers, and no pick is remembered.
                account: undefined,
                model: `codex-model`,
                // Codex's own last loop, not the one this chat ran Claude on.
                harness: `claude-code`,
                displacedModel: undefined,
            },
            // The sandbox is told, so the words already waiting go where the next message goes.
            effects: { kept: true, remember: { provider: `codex`, value: `codex-model` }, segmentCut: true, divider: `refresh`, tell: true },
        });
    });

    it(`comes back to the held session's own account when switched back to its runtime`, () => {
        const away = { ...SEEDED, provider: `codex` as const, account: `codex-account`, model: `codex-model` };
        const world = { ...WORLD, session: { ...CLAUDE_SESSION, account: `the-session-account` } };

        expect(reduceSelection(away, { kind: `selectProvider`, provider: `claude` }, world).selection.account).toBe(`the-session-account`);
    });

    it(`owes the app's own move back, once, and remembers nothing`, () => {
        const moved = reduceSelection(SEEDED, { kind: `repointProvider`, provider: `codex` }, WORLD);
        expect(moved).toEqual({
            selection: {
                ...SEEDED,
                provider: `codex`,
                account: undefined,
                model: `codex-model`,
                harness: `claude-code`,
                movedFrom: { provider: `claude`, value: `claude-model` },
            },
            effects: { segmentCut: true, divider: `refresh` },
        });

        // A second move keeps the first debt: the reader is owed what they had, not a stop on the way.
        const again = reduceSelection(moved.selection, { kind: `repointProvider`, provider: `grok` }, WORLD).selection;
        expect(again.movedFrom).toEqual({ provider: `claude`, value: `claude-model` });
    });

    it(`gives the moved pick back, model and all, but not when nothing is owed`, () => {
        const moved = {
            ...SEEDED,
            provider: `codex` as const,
            account: `codex-account`,
            model: `codex-model`,
            movedFrom: { provider: `claude` as const, value: `opus` },
        };

        expect(reduceSelection(moved, { kind: `restoreProvider` }, WORLD)).toEqual({
            selection: { ...moved, provider: `claude`, account: undefined, model: `opus`, modelSeeded: false, movedFrom: undefined },
            effects: { segmentCut: true, divider: `refresh` },
        });
        expect(reduceSelection(SEEDED, { kind: `restoreProvider` }, WORLD).selection).toBe(SEEDED);
    });
});

describe(`the model`, () => {
    it(`takes the reader's pick, ends both debts and Auto, and is remembered`, () => {
        const owed = { ...SENT, auto: true, displacedModel: `sonnet`, movedFrom: { provider: `codex` as const, value: `codex-model` } };

        expect(reduceSelection(owed, { kind: `selectModel`, pick: { provider: `claude`, value: `haiku` } }, WORLD)).toEqual({
            selection: { ...owed, auto: false, model: `haiku`, modelSeeded: false, displacedModel: undefined, movedFrom: undefined },
            effects: { kept: true, remember: { provider: `claude`, value: `haiku` }, divider: `refresh`, tell: true },
        });
    });

    it(`takes another provider's model as that provider's switch, and its own provider's even mid-turn`, () => {
        expect(reduceSelection(SENT, { kind: `selectModel`, pick: { provider: `codex`, value: `gpt-5` } }, WORLD).selection).toEqual({
            ...SENT,
            provider: `codex`,
            account: undefined,
            model: `gpt-5`,
            modelSeeded: false,
            harness: `claude-code`,
        });
        expect(reduceSelection(SENT, { kind: `selectModel`, pick: { provider: `claude`, value: `haiku` } }, LIVE).selection.model).toBe(`haiku`);
    });

    // The picker's footer lists a sign-in's accounts beside the vendor's API key filed under it (PickerAccounts): picking
    // an account from the key is a provider switch that names the account, which the next turn carries.
    it(`takes an account picked with another provider's model as the person's pick, told to the sandbox in one with it`, () => {
        const onKey = { ...SENT, provider: `endpoint/anthropic`, model: `claude-opus-5-20260201` };
        const pick = { provider: `claude`, value: `claude-opus-5` };

        expect(reduceSelection(onKey, { kind: `selectModel`, pick, account: `work` }, WORLD)).toEqual({
            selection: {
                ...onKey,
                provider: `claude`,
                model: `claude-opus-5`,
                modelSeeded: false,
                harness: `native`,
                pickedAccount: `work`,
            },
            effects: { kept: true, remember: pick, segmentCut: true, divider: `refresh`, tell: true },
        });
        // A generating turn holds its credential: the model is picked, the account is not.
        expect(reduceSelection(SENT, { kind: `selectModel`, pick: { provider: `claude`, value: `haiku` }, account: `work` }, LIVE).selection).toMatchObject({
            model: `haiku`,
            pickedAccount: undefined,
        });
    });

    it(`arms Auto for the Auto row, leaving provider and model to run on if the reading never lands`, () => {
        expect(reduceSelection(SEEDED, { kind: `selectModel`, pick: { provider: AUTO_PROVIDER, value: `` } }, WORLD)).toEqual({
            selection: { ...SEEDED, auto: true },
            effects: { defaults: { auto: true } },
        });
    });

    it(`owes back the first model a thin catalog moved it off, and nothing for an empty one`, () => {
        const displaced = reduceSelection(SEEDED, { kind: `displaceModel`, model: `sonnet` }, WORLD);
        expect(displaced).toEqual({ selection: { ...SEEDED, model: `sonnet`, modelSeeded: false, displacedModel: `claude-model` }, effects: { divider: `refresh` } });
        expect(reduceSelection(displaced.selection, { kind: `displaceModel`, model: `haiku` }, WORLD).selection.displacedModel).toBe(`claude-model`);
        expect(reduceSelection({ ...SEEDED, model: `` }, { kind: `displaceModel`, model: `sonnet` }, WORLD).selection.displacedModel).toBeUndefined();

        expect(reduceSelection(displaced.selection, { kind: `restoreModel` }, WORLD)).toEqual({
            selection: { ...SEEDED, model: `claude-model`, modelSeeded: false, displacedModel: undefined },
            effects: { divider: `refresh` },
        });
    });

    // Google's `gemini-4-neon-high` became a level of `gemini-4-neon-xhigh`: a chat pinned to it keeps running the same
    // model, from the row the picker lists, with the level on the meter where the id named one.
    it(`moves a chat off a folded row onto the row it folds into, at the level the id named, owing nothing back`, () => {
        expect(reduceSelection(SEEDED, { kind: `foldModel`, model: `neon`, effort: `high` }, WORLD)).toEqual({
            selection: { ...SEEDED, model: `neon`, modelSeeded: false, effortPick: `high` },
            effects: { divider: `refresh` },
        });
        // A bare family id names no level: the chat's own stays.
        expect(reduceSelection(SEEDED, { kind: `foldModel`, model: `neon` }, WORLD).selection.effortPick).toBe(SEEDED.effortPick);
        // A running turn keeps what it went out on; the next catalog read moves the chat.
        expect(reduceSelection(SEEDED, { kind: `foldModel`, model: `neon`, effort: `high` }, PARKED).selection).toBe(SEEDED);
    });
});

// A chat seeded before its catalog answered was seeded from the pick as stored, or the compile-time floor's head
// (claude-opus-5), and kept it once the catalog listed Opus 5 among the older versions: every such chat opened on it.
describe(`a seeded model, once a catalog answers`, () => {
    const resolved: PickWorld = { ...WORLD, rememberedModel: (provider) => `${provider}-newest` };

    it(`resolves again a model nobody named, on a chat that has sent nothing`, () => {
        expect(reduceSelection(SEEDED, { kind: `reseatModel` }, resolved)).toEqual({ selection: { ...SEEDED, model: `claude-newest` }, effects: {} });
    });

    it(`leaves a model named here, by a card, by a restored tab, or one a turn already went out on`, () => {
        const named = reduceSelection(SEEDED, { kind: `selectModel`, pick: { provider: `claude`, value: `haiku` } }, WORLD).selection;
        const worn = reduceSelection(SEEDED, { kind: `wearModel`, pin: { provider: `claude`, model: `haiku` } }, WORLD).selection;
        const restored = reduceSelection(SEEDED, { kind: `set`, picks: { model: `haiku` } }, WORLD).selection;
        const sent = reduceSelection(SEEDED, { kind: `sent` }, WORLD).selection;
        for (const selection of [named, worn, restored, sent]) {
            expect(reduceSelection(selection, { kind: `reseatModel` }, resolved).selection).toBe(selection);
        }
        // Nor a chat the daemon already holds a session for.
        expect(reduceSelection(SEEDED, { kind: `reseatModel` }, { ...resolved, session: CLAUDE_SESSION }).selection).toBe(SEEDED);
    });

    it(`resolves a restored tab's model again when it was a seed in the window that stored it`, () => {
        const restored = reduceSelection(SEEDED, { kind: `set`, picks: { model: `claude-opus-5` }, seededModel: true }, WORLD).selection;
        expect(reduceSelection(restored, { kind: `reseatModel` }, resolved).selection.model).toBe(`claude-newest`);
    });
});

describe(`the settings`, () => {
    // Max is refused with thinking off, so the two are one choice and the last press makes it, for the next new chat too.
    it(`switches thinking on with Max, leaves Max with thinking off, and moves neither for any other tier`, () => {
        const off = { ...SEEDED, effortPick: `xhigh`, thinking: false };
        const maxed = reduceSelection(off, { kind: `setEffort`, effort: `max` }, WORLD);
        expect([maxed.selection.effortPick, maxed.selection.thinking]).toEqual([`max`, true]);
        expect(maxed.effects.defaults).toEqual({ effort: `max`, thinking: true });

        const quiet = reduceSelection(maxed.selection, { kind: `setThinking`, thinking: false }, WORLD);
        expect([quiet.selection.effortPick, quiet.selection.thinking]).toEqual([`high`, false]);
        expect(quiet.effects).toEqual({ defaults: { effort: `high`, thinking: false }, tell: true });

        expect(reduceSelection(off, { kind: `setEffort`, effort: `low` }, WORLD).effects.defaults).toEqual({ effort: `low` });
        expect(reduceSelection(off, { kind: `setThinking`, thinking: true }, WORLD).effects).toEqual({ defaults: { thinking: true } });
    });

    it(`takes an account while a card waits, owing the divider to the settle, and tells the sandbox`, () => {
        expect(reduceSelection(SEEDED, { kind: `selectAccount`, account: `second` }, PARKED)).toEqual({
            selection: { ...SEEDED, pickedAccount: `second`, switchedMidTurn: true },
            effects: { kept: true, tell: true, divider: `refresh` },
        });
    });

    it(`stands on the account a stopped turn moved to as where the chat runs, no pick left to wait for`, () => {
        expect(reduceSelection({ ...SEEDED, pickedAccount: `first` }, { kind: `accountMoved`, account: `second` }, WORLD)).toEqual({
            selection: { ...SEEDED, account: `second`, pickedAccount: undefined },
            effects: { divider: `refresh` },
        });
    });
});

// A turn keeps the settings it runs on: every pick that would change them under it waits for it to settle.
describe(`a live turn`, () => {
    const OWED: Selection = { ...SENT, movedFrom: { provider: `codex`, value: `codex-model` } };

    it.each<[string, PickAction]>([
        [`a provider`, { kind: `selectProvider`, provider: `codex` }],
        [`another provider's model`, { kind: `selectModel`, pick: { provider: `codex`, value: `gpt-5` } }],
        [`a card's model`, { kind: `wearModel`, pin: { provider: `claude`, model: `haiku` } }],
        [`Auto`, { kind: `setAuto`, auto: true }],
        [`a harness`, { kind: `selectHarness`, harness: `claude-code` }],
        [`an account, while the model writes`, { kind: `selectAccount`, account: `second` }],
        [`the moved pick back`, { kind: `restoreProvider` }],
    ])(`refuses %s, changing nothing`, (_name, action) => {
        expect(reduceSelection(OWED, action, LIVE).selection).toBe(OWED);
    });
});

describe(`the session`, () => {
    it(`binds the daemon's session, taking its account on a local chat of the same provider`, () => {
        const unpinned = { ...SEEDED, account: undefined };
        const bound = { ...CLAUDE_SESSION, account: `served` };

        expect(reduceSelection(unpinned, { kind: `bindSession`, session: bound }, WORLD)).toEqual({
            selection: { ...unpinned, account: `served` },
            effects: { session: bound, divider: `refresh` },
        });
        expect(reduceSelection(unpinned, { kind: `bindSession`, session: bound }, { ...WORLD, local: false }).selection).toBe(unpinned);
        expect(reduceSelection(unpinned, { kind: `bindSession`, session: { ...bound, provider: `codex` } }, WORLD).selection).toBe(unpinned);
        expect(reduceSelection(SEEDED, { kind: `bindSession`, session: { ...bound, account: undefined } }, WORLD).selection).toBe(SEEDED);
    });

    // The seeded default, a restored tab's account, the account before a move another window made: each is this window's
    // guess, and left standing the next message took the conversation back to it, retiring its session on the way.
    it(`replaces an account this window only guessed with the one the conversation runs on`, () => {
        const bound = { ...CLAUDE_SESSION, account: `served` };

        expect(reduceSelection(SEEDED, { kind: `bindSession`, session: bound }, WORLD)).toEqual({
            selection: { ...SEEDED, account: `served` },
            effects: { session: bound, divider: `refresh` },
        });
    });

    // The session the daemon reports is where the conversation RAN: a parked turn's own, or a record read before the pick
    // reached it. Taken over the pick, it sent the next press back to the account the person had just moved off.
    it(`keeps a pick over the session the daemon reports, until a turn runs on it`, () => {
        const picked = reduceSelection(SEEDED, { kind: `selectAccount`, account: `second` }, WORLD).selection;

        const bound = reduceSelection(picked, { kind: `bindSession`, session: CLAUDE_SESSION }, WORLD);
        expect(bound).toEqual({
            selection: { ...picked, account: `claude-account` },
            effects: { session: CLAUDE_SESSION },
        });
        expect(accountOf(bound.selection)).toBe(`second`);
        // The session already held, read again, is no run on the pick; a new one minted there is.
        const onPick = { ...CLAUDE_SESSION, account: `second` };
        expect(reduceSelection(picked, { kind: `bindSession`, session: onPick }, { ...WORLD, session: onPick }).selection.pickedAccount).toBe(`second`);
        const ranThere = { ...onPick, id: `s-2` };
        expect(reduceSelection(picked, { kind: `bindSession`, session: ranThere }, { ...WORLD, session: CLAUDE_SESSION })).toEqual({
            selection: { ...picked, account: `second`, pickedAccount: undefined },
            effects: { session: ranThere },
        });
    });

    // 2026-12-19: the daemon moved a chat off its Anthropic key, out of credit, onto the Claude sign-in with the same
    // model; the composer stayed on the key and the next message went back to it, refused again.
    it(`follows the daemon's move off a refused API key onto the sign-in it is filed under, with the same model`, () => {
        const onKey: Selection = { ...SENT, provider: `endpoint/anthropic`, model: `claude-opus-5-5`, account: undefined };
        const keySession: SessionRef = { id: `s-key`, provider: `endpoint/anthropic`, account: undefined, harness: `native` };
        const moved: SessionRef = { id: `s-moved`, provider: `claude`, account: `home`, harness: `native` };

        expect(reduceSelection(onKey, { kind: `bindSession`, session: moved }, { ...WORLD, session: keySession })).toEqual({
            selection: { ...onKey, provider: `claude`, harness: `native`, account: `home`, model: `claude-opus-5-5-20261201`, modelSeeded: false },
            effects: { session: moved },
        });
        // The same session read again after the person picked the key back: their pick stands.
        expect(reduceSelection(onKey, { kind: `bindSession`, session: moved }, { ...WORLD, session: moved }).selection).toBe(onKey);
        // A session on any provider the key is not filed under, or a model the sign-in does not list, is not taken.
        expect(reduceSelection(onKey, { kind: `bindSession`, session: { ...moved, provider: `codex` } }, WORLD).selection).toBe(onKey);
        const otherModel = { ...onKey, model: `claude-haiku-9` };
        expect(reduceSelection(otherModel, { kind: `bindSession`, session: moved }, WORLD).selection).toBe(otherModel);
        // Nor on a chat another box holds.
        expect(reduceSelection(onKey, { kind: `bindSession`, session: moved }, { ...WORLD, local: false }).selection).toBe(onKey);
    });

    it(`resumes a history session on Claude, on auto, in the native loop, planning first`, () => {
        const away = { ...SENT, provider: `codex` as const, account: `codex-account`, model: `codex-model`, displacedModel: `gpt-4` };

        expect(reduceSelection(away, { kind: `resumeHistory`, sessionId: `s-9` }, WORLD)).toEqual({
            selection: {
                ...away,
                modePick: `plan`,
                provider: `claude`,
                harness: `native`,
                account: undefined,
                model: `claude-model`,
                displacedModel: undefined,
                sent: undefined,
            },
            effects: { session: { id: `s-9`, provider: `claude`, account: undefined, harness: `native` } },
        });
    });
});

// The sandbox holds a pick until a turn begins on it and says so on the card, whichever device it was made on.
describe(`a pick the sandbox says it holds`, () => {
    const HEARD: HeldPick = { agent: `codex`, harness: `claude-code`, model: `gpt-5`, effort: `low`, account: `team` };

    it(`stands in the composer whole, telling the sandbox nothing back`, () => {
        const before: Selection = { ...SENT, account: `mine`, auto: true, displacedModel: `sonnet` };

        expect(reduceSelection(before, { kind: `pickHeard`, picked: HEARD }, WORLD)).toEqual({
            selection: {
                ...before,
                provider: `codex`,
                harness: `claude-code`,
                account: undefined,
                pickedAccount: `team`,
                model: `gpt-5`,
                modelSeeded: false,
                effortPick: `low`,
                auto: false,
                displacedModel: undefined,
            },
            effects: { segmentCut: true, divider: `refresh` },
        });
    });

    it(`is where the conversation runs once a turn has begun on it`, () => {
        const standing: Selection = { ...SENT, account: `mine`, pickedAccount: `second` };

        expect(reduceSelection(standing, { kind: `pickHeard`, picked: undefined }, WORLD)).toEqual({
            selection: { ...standing, account: `second`, pickedAccount: undefined },
            effects: {},
        });
        expect(reduceSelection(SENT, { kind: `pickHeard`, picked: undefined }, WORLD).selection).toBe(SENT);
    });
});

describe(`what a fork and a restore write`, () => {
    it(`hands a fork the source's picks, not its debts, its Auto or its divider facts`, () => {
        const source: Selection = {
            ...SENT,
            provider: `codex`,
            harness: `claude-code`,
            account: `codex-account`,
            model: `gpt-5`,
            effortPick: `max`,
            thinking: false,
            fast: true,
            modePick: `plan`,
            auto: true,
            displacedModel: `gpt-4`,
            switchedMidTurn: true,
        };

        expect(reduceSelection(SEEDED, { kind: `adopt`, from: source }, WORLD).selection).toEqual({
            ...SEEDED,
            provider: `codex`,
            harness: `claude-code`,
            account: `codex-account`,
            model: `gpt-5`,
            effortPick: `max`,
            thinking: false,
            fast: true,
            modePick: `plan`,
        });
    });

    it(`writes picks outright with no rule, asking only that the divider follow where the next turn runs`, () => {
        expect(reduceSelection(SEEDED, { kind: `set`, picks: { actsAs: `maya`, account: `second` } }, LIVE)).toEqual({
            selection: { ...SEEDED, actsAs: `maya`, account: `second` },
            effects: { divider: `refresh` },
        });
        expect(reduceSelection(SEEDED, { kind: `set`, picks: { actsAs: `maya`, modePick: `plan` } }, LIVE)).toEqual({
            selection: { ...SEEDED, actsAs: `maya`, modePick: `plan` },
            effects: {},
        });
    });
});

// The live turn is still being prepared: the reader's own pick lands on it (TurnClient.moveTurn), as on an idle chat.
describe(`a live turn nothing of which was sent`, () => {
    const UNSPENT: PickWorld = { ...LIVE, unspent: true, session: CLAUDE_SESSION };

    it(`holds none of the reader's picks back, and owes each a divider should the turn stay where it is`, () => {
        const provider = reduceSelection(SENT, { kind: `selectProvider`, provider: `codex` }, UNSPENT);
        expect(provider.selection).toMatchObject({ provider: `codex`, model: `codex-model`, switchedMidTurn: true });
        expect(provider.effects.tell).toBe(true);
        const model = reduceSelection(SENT, { kind: `selectModel`, pick: { provider: `codex`, value: `gpt` }, account: `c-1` }, UNSPENT);
        expect(model.selection).toMatchObject({ provider: `codex`, model: `gpt`, pickedAccount: `c-1`, switchedMidTurn: true });
        const account = reduceSelection(SENT, { kind: `selectAccount`, account: `second` }, UNSPENT);
        expect(account.selection).toMatchObject({ pickedAccount: `second`, switchedMidTurn: true });
        expect(account.effects.tell).toBe(true);
        expect(reduceSelection(SENT, { kind: `selectHarness`, harness: `claude-code` }, UNSPENT).selection).toMatchObject({ harness: `claude-code`, switchedMidTurn: true });
    });

    it(`keeps the app's own moves and Auto waiting, which no turn follows`, () => {
        for (const action of [{ kind: `repointProvider`, provider: `codex` }, { kind: `setAuto`, auto: true }, { kind: `selectModel`, pick: AUTO_PICK }] satisfies PickAction[]) {
            expect(reduceSelection(SENT, action, UNSPENT).selection).toBe(SENT);
        }
    });

    it(`measures the next swap from the pick the turn moved onto, or from where it stood once the turn is called back`, () => {
        const picked: Selection = { ...SENT, model: `other`, switchedMidTurn: true };
        const moved = reduceSelection(picked, { kind: `moved` }, UNSPENT).selection;
        expect(moved).toEqual({ ...picked, sent: { ...SENT_ON_CLAUDE, model: `other`, over: CLAUDE_SESSION }, switchedMidTurn: false });
        expect(reduceSelection(moved, { kind: `calledBack`, sent: SENT_ON_CLAUDE, spent: undefined }, UNSPENT).selection).toEqual({ ...moved, sent: SENT_ON_CLAUDE });
    });

    it(`has the account pick the turn spent stand again, but for one made since or for another account`, () => {
        const calledBack = (selection: Selection): string | undefined =>
            reduceSelection(selection, { kind: `calledBack`, sent: undefined, spent: `second` }, UNSPENT).selection.pickedAccount;
        expect(calledBack({ ...SENT, account: `second` })).toBe(`second`);
        expect(calledBack({ ...SENT, account: `second`, pickedAccount: `third` })).toBe(`third`);
        expect(calledBack({ ...SENT, provider: `codex`, account: undefined })).toBeUndefined();
    });
});

describe(`a turn's own moments`, () => {
    it(`measures the next swap from the model a turn went out on, freezing the divider into the record`, () => {
        expect(reduceSelection(SEEDED, { kind: `sent` }, WORLD)).toEqual({
            selection: { ...SEEDED, sent: SENT_ON_CLAUDE, modelSeeded: false },
            effects: { divider: `freeze` },
        });
    });

    describe(`the account its turn went out on`, () => {
        const PLACED: Selection = { ...SEEDED, account: `first`, recorded: { provider: `claude`, account: `first` } };
        const heard = (selection: Selection, account: string | undefined, world = WORLD, provider: Selection["provider"] = `claude`): Selection =>
            reduceSelection(selection, { kind: `recordHeard`, on: { provider, account } }, world).selection;

        it(`is held from the press on a chat on auto, and not over an account it already has`, () => {
            const sent = (selection: Selection) => reduceSelection(selection, { kind: `sent`, account: `first` }, WORLD).selection;
            expect(sent(SEEDED)).toEqual({ ...PLACED, sent: { ...SENT_ON_CLAUDE, account: `first` }, modelSeeded: false });
            expect(sent({ ...SEEDED, account: `second` })).toMatchObject({ account: `second`, recorded: undefined });
            expect(sent({ ...SEEDED, pickedAccount: `second` })).toMatchObject({ account: undefined, pickedAccount: `second`, recorded: undefined });
        });

        it(`goes where the sandbox's record goes, for a chat standing where that stood`, () => {
            expect(heard(SEEDED, `first`)).toEqual(PLACED);
            expect(heard(PLACED, `second`)).toMatchObject({ account: `second`, recorded: { provider: `claude`, account: `second` } });
            // A chat opened on its session alone, moved since with no turn running.
            expect(heard({ ...SEEDED, account: `claude-account` }, `second`, { ...WORLD, session: CLAUDE_SESSION }).account).toBe(`second`);
        });

        it(`stays on an account written for the next turn, a person's pick and another provider's, and on a record naming none`, () => {
            expect(heard({ ...PLACED, account: `pinned` }, `second`).account).toBe(`pinned`);
            expect(accountOf(heard({ ...PLACED, pickedAccount: `picked` }, `second`))).toBe(`picked`);
            expect(heard({ ...SEEDED, provider: `codex` }, `second`).account).toBeUndefined();
            expect(heard(PLACED, undefined).account).toBe(`first`);
        });

        it(`has a divider drawn meanwhile measured again once the session says the move its card said first`, () => {
            const bind = (account: string, world: PickWorld) => reduceSelection(PLACED, { kind: `bindSession`, session: { ...CLAUDE_SESSION, account } }, world).effects.divider;
            expect(bind(`first`, { ...WORLD, session: CLAUDE_SESSION })).toBe(`refresh`);
            expect(bind(`first`, { ...WORLD, session: { ...CLAUDE_SESSION, account: `first` } })).toBeUndefined();
            expect(bind(`first`, WORLD)).toBeUndefined();
        });

        it(`is shown again on the way back from another provider, before any session said it`, () => {
            const away = reduceSelection(PLACED, { kind: `selectProvider`, provider: `codex` }, WORLD).selection;
            expect(away.account).toBeUndefined();
            expect(reduceSelection(away, { kind: `selectProvider`, provider: `claude` }, WORLD).selection.account).toBe(`first`);
        });

        it(`goes back to auto when the sandbox holds nothing of the chat, on the provider it was placed on`, () => {
            const placed = { provider: `claude`, recorded: undefined } as const;
            expect(reduceSelection(PLACED, { kind: `unplaced`, placed }, WORLD).selection).toEqual(SEEDED);
            expect(reduceSelection({ ...PLACED, provider: `cursor`, account: `theirs` }, { kind: `unplaced`, placed }, WORLD).selection).toMatchObject({ account: `theirs`, recorded: undefined });
        });
    });

    it(`remembers where a held turn ran again, but not a model, which the sandbox may have kept`, () => {
        const world: PickWorld = { ...WORLD, session: CLAUDE_SESSION };
        const picked: Selection = { ...SEEDED, pickedAccount: `second` };

        expect(reduceSelection(picked, { kind: `rerun` }, world)).toEqual({
            selection: { ...picked, sent: { ...SENT_ON_CLAUDE, account: `second`, model: undefined, over: CLAUDE_SESSION } },
            effects: { divider: `freeze` },
        });
        expect(sentModelOf(reduceSelection({ ...SENT, model: `haiku` }, { kind: `rerun` }, world).selection)).toBe(`claude-model`);
    });

    it(`measures no model swap across a provider or a loop, and the last one again once back on it`, () => {
        const away = reduceSelection(SENT, { kind: `selectProvider`, provider: `codex` }, WORLD).selection;

        expect(sentModelOf(away)).toBeUndefined();
        expect(sentModelOf({ ...SENT, harness: `claude-code` })).toBeUndefined();
        expect(sentModelOf(reduceSelection(away, { kind: `selectProvider`, provider: `claude` }, WORLD).selection)).toBe(`claude-model`);
    });

    it(`owes a settle the divider for a segment switched while it ran, once`, () => {
        const switched = { ...SEEDED, switchedMidTurn: true };

        expect(reduceSelection(switched, { kind: `settled` }, WORLD)).toEqual({ selection: SEEDED, effects: { divider: { settle: true } } });
        expect(reduceSelection(SEEDED, { kind: `settled` }, WORLD)).toEqual({ selection: SEEDED, effects: { divider: { settle: false } } });
    });

    it(`spends Auto's mark on the one turn that takes its settings`, () => {
        expect(reduceSelection({ ...SEEDED, autoPicked: true }, { kind: `settingsTaken` }, WORLD).selection).toEqual(SEEDED);
        expect(reduceSelection(SEEDED, { kind: `settingsTaken` }, WORLD).selection).toBe(SEEDED);
        // The loop the turn goes out on is the chat's from then on, and picking that same loop is no switch.
        const signedIn: PickWorld = { ...WORLD, runningHarness: () => `vendor` };
        const grok: Selection = { ...SEEDED, provider: `grok` };
        expect(reduceSelection(grok, { kind: `settingsTaken` }, signedIn).selection).toEqual({ ...grok, harness: `vendor` });
        expect(reduceSelection(grok, { kind: `selectHarness`, harness: `vendor` }, signedIn).selection).toBe(grok);
    });

    // Picking the account the conversation already runs on changes nothing the selection shows, but the next turn names
    // it (accountIntent): that is how a person tries an account the daemon holds turns off, until a turn runs there.
    it(`marks an account picked by hand, even the one already shown, until a turn naming it runs`, () => {
        const onIt = { ...SEEDED, account: `second` };
        const picked = reduceSelection(onIt, { kind: `selectAccount`, account: `second` }, WORLD).selection;

        expect(picked).toEqual({ ...onIt, pickedAccount: `second` });
        // Settings taken are no turn run: words queued behind a card go into the parked turn, on its own account.
        expect(reduceSelection(picked, { kind: `settingsTaken` }, WORLD).selection).toBe(picked);
        expect(reduceSelection(picked, { kind: `accountTaken`, account: `second` }, WORLD).selection).toEqual(onIt);
        // A turn that ran on an earlier pick spends nothing of the one made since.
        expect(reduceSelection(picked, { kind: `accountTaken`, account: `first` }, WORLD).selection).toBe(picked);
        expect(reduceSelection(picked, { kind: `selectProvider`, provider: `codex` }, WORLD).selection.pickedAccount).toBeUndefined();
        // Written outright (a restored tab, the fleet's record of the run), an account is nobody's hand pick.
        expect(reduceSelection(picked, { kind: `set`, picks: { account: `third` } }, WORLD).selection).toEqual({ ...onIt, account: `third` });
    });
});

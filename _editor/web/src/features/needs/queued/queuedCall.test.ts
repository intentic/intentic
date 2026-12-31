// What the queued card says of a call, and draws behind its one hover card: pure, so every source and gate is a row here.
import "@intentic/testing/dom";
import type { QueuedCall, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { callFacts, queuedLanes, queuedText, queuedWhy } from "./queuedCall";

type Why = Pick<QueuedNeed, `source` | `because` | `outsideFrom`>;
const outside = (outsideFrom?: QueuedNeed[`outsideFrom`]): Why => ({
    source: `outside`,
    because: `this turn took in outside content`,
    ...(outsideFrom ? { outsideFrom } : {}),
});

it.each<[string, Why, string]>([
    [`a known source label, in words`, outside([{ kind: `source`, words: `web` }]), `A web page`],
    [`the daemon's own words for a source, sentence-cased`, outside([{ kind: `source`, words: `a fetched web page` }]), `A fetched web page`],
    [`a connection's name as it is`, outside([{ kind: `source`, words: `github` }]), `github`],
    [
        `how many conversations carried it`,
        outside([
            { kind: `conversation`, handle: `mirror-ja45` },
            { kind: `source`, words: `shell-fetch` },
        ]),
        `Fetched in the shell, through 1 chat`,
    ],
    [`a subagent's report`, outside([{ kind: `runtime`, runtime: `pi` }]), `A subagent on pi`],
    [`a source it could not read`, outside(), `Outside content`],
    [`a payment over the cap`, { source: `cap`, because: `$12.50 is above the owner's cap for payments made unasked` }, `Above your payment cap`],
    [
        `a host off the wallet's allow list`,
        { source: `allow-list`, because: `the host is not on the wallet's allow list` },
        `Off your wallet’s allow list`,
    ],
    [
        `the owner's guardrail`,
        { source: `posture`, because: `the owner's guardrails hold payments for them by the sandbox's guardrail posture` },
        `Held by your guardrail`,
    ],
])(`says why it waited: %s`, (_case, subject, said) => {
    expect(queuedWhy(subject).text).toBe(said);
});

it(`keeps the daemon's whole reason for the hover card where the line's few words leave something out`, () => {
    expect(queuedWhy({ source: `cap`, because: `$12.50 is above the owner's cap for payments made unasked` }).told).toBe(
        `$12.50 is above the owner's cap for payments made unasked`,
    );
    expect(queuedWhy(outside([{ kind: `source`, words: `web` }])).told).toBeUndefined();
    // One queued before the chain was kept says it in the daemon's words there instead.
    expect(queuedWhy(outside()).told).toBe(`this turn took in outside content`);
});

it(`draws how outside content came in from where it first did to this agent, then what a yes lets through and what it does not`, () => {
    const lanes = queuedLanes(
        outside([
            { kind: `conversation`, handle: `mirror-ja45` },
            { kind: `conversation`, handle: `fawn-8r92` },
            { kind: `source`, words: `shell-fetch` },
        ]),
    );
    expect(lanes.map((lane) => [lane.name, lane.steps.map((step) => step.text)])).toEqual([
        [`How it came in`, [`Fetched in the shell`, `fawn-8r92`, `mirror-ja45`, `This agent`]],
        [`Allow once`, [`This exact call`, `Runs once`]],
        [`After that`, [`Anything else`, `Decided again`]],
    ]);
    // With no chain to draw (a payment, a guardrail), only what a yes does.
    expect(queuedLanes({ source: `cap` }).map((lane) => lane.name)).toEqual([`Allow once`, `After that`]);
});

it.each<[string, QueuedCall, string[][]]>([
    [
        `a command in a WSL distro and folder`,
        { gate: `device-command`, device: `ada-pc`, program: `make`, how: `command`, in: `wsl:Ubuntu`, cwd: `/home/ada` },
        [
            [`ubuntu`, `Ubuntu`],
            [`folder`, `/home/ada`],
        ],
    ],
    [
        `a command on the Windows side`,
        { gate: `device-command`, device: `ada-pc`, program: `dir`, how: `command`, in: `windows` },
        [[`windows`, `Windows side`]],
    ],
    [
        `a phone's command`,
        { gate: `device-command`, device: `jurek`, program: `pm list packages`, how: `phone-command` },
        [[`mobile`, `Phone on jurek`]],
    ],
    [
        `a payment`,
        { gate: `payment`, amountUsd: `1`, payTo: `0xabc`, host: `a.dev`, network: `base`, method: `GET`, url: `https://a.dev` },
        [
            [`wallet`, `To 0xabc`],
            [`link`, `On base`],
        ],
    ],
    [
        `a card purchase`,
        {
            gate: `card`,
            rail: `issuing`,
            merchantUrl: `https://s.dev/c`,
            merchantHost: `s.dev`,
            amount: `4.99`,
            amountMinor: 499,
            currency: `eur`,
            limit: `5.24`,
        },
        [[`credit-card`, `Virtual card, up to 5.24 EUR`]],
    ],
    [
        `one of the editor's own actions, which the quoted command names whole`,
        { gate: `manage`, action: `peers.addRunner`, text: `manage peers.addRunner host=omen name=build` },
        [],
    ],
    [
        `a secret typed into a window`,
        { gate: `secret-send`, secrets: [`TOKEN`], tool: `type`, hosts: [], place: `a window on ada-pc` },
        [[`key`, `a window on ada-pc`]],
    ],
    [
        `a secret sent by a command, which the quote shows`,
        { gate: `secret-send`, secrets: [`TOKEN`], tool: `Bash`, text: `curl`, hosts: [`x.dev`], place: `x.dev` },
        [],
    ],
])(`puts under %s what its title cannot carry, as a glyph and a few words`, (_case, call, facts) => {
    expect(callFacts(call).map((fact) => [fact.icon, [fact.text, fact.code].filter(Boolean).join(` `)])).toEqual(facts);
});

it(`quotes an editor action as the command that asks for it`, () => {
    expect(queuedText({ gate: `manage`, action: `agents.land`, text: `manage agents.land id=c1` })).toEqual({ text: `manage agents.land id=c1`, shell: true });
});

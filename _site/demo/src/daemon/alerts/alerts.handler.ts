import { type Alert, isOpenAlert } from "@intentic/sandbox-contract/schemas/alerts";
import { refuse } from "@intentic/contract-serve";
import type { Doors } from "../doors";
import { listeners } from "../board/roster";

// An alert (docs/architecture/alerts.md), raised a moment into the visit when the address asks for one with `?alert=`:
//   now     one reply with a quarter of an hour on it; sending it posts it
//   soon    the same with half a minute, so the clock's end can be looked at
//   two     a second one behind it
//   fails   the reply does not go out, so what the card hands back can be looked at
// No other visit raises one: an interruption nobody asked for is no way to meet the product.

type Script = `now` | `soon` | `two` | `fails`;
const SCRIPTS: readonly Script[] = [`now`, `soon`, `two`, `fails`];

const asked = new URL(window.location.href).searchParams.get(`alert`);
const script = SCRIPTS.find((candidate) => candidate === asked);

const RAISED_AFTER_MS = 2_500;
const CARRIED_OUT_AFTER_MS = 2_500;
const SECOND = 1_000;

let alerts: readonly Alert[] = [];

const push = (): void => {
    for (const listener of listeners) {
        listener({ kind: `runtimeChanged`, domains: [`alerts`] });
    }
};
const change = (id: string, next: Partial<Alert>): void => {
    alerts = alerts.map((alert) => (alert.id === id ? { ...alert, ...next } : alert));
    push();
};
const raise = (alert: Omit<Alert, `state` | `raisedAt` | `expiresAt`>, seconds: number): void => {
    const raisedAt = Date.now();
    alerts = [...alerts, { ...alert, state: `open`, raisedAt, expiresAt: raisedAt + seconds * SECOND }];
    push();
    // A hold moves its end, so each lapse looks again at when that is.
    const lapse = (): void => {
        const standing = alerts.find((candidate) => candidate.id === alert.id);
        if (standing === undefined || !isOpenAlert(standing)) {
            return;
        }
        const left = standing.expiresAt - Date.now();
        if (left > 0) {
            setTimeout(lapse, left);
        } else {
            change(alert.id, { state: `lapsed` });
        }
    };
    setTimeout(lapse, seconds * SECOND);
};

if (script !== undefined) {
    setTimeout(() => {
        const postedAt = Date.now() - 70 * SECOND;
        raise(
            {
                id: `alert_launch`,
                title: `Grace Hopper posted on X`,
                source: {
                    logo: `x`,
                    url: `https://x.com/`,
                    quote: `Every team I talk to has the same backlog now: not features, but pull requests an agent opened at 3am.\n\nWho reads all of them?`,
                    at: postedAt,
                },
                choices: [
                    { id: `night-shift`, text: `The night shift writes, the day shift reads. We invented the newspaper.` },
                    { id: `reviewer`, text: `Another agent, obviously. The humans are busy reviewing the reviewer.` },
                    { id: `small`, text: `Whoever made them small enough to read. A 40-line PR at 3am is a gift, a 4,000-line one is a hostage note.` },
                ],
                action: `Reply`,
                limit: 280,
                otherwise: `nothing is posted`,
            },
            script === `soon` ? 30 : 15 * 60,
        );
        if (script === `two`) {
            raise(
                {
                    id: `alert_stock`,
                    title: `The supplier's price drops for ten minutes`,
                    source: { quote: `Linen shirts, 400 pieces, $6.10 instead of $8.40.`, at: postedAt },
                    choices: [{ id: `order`, text: `Order all 400 at $6.10.` }],
                    action: `Order`,
                    otherwise: `the order goes out at the usual price tomorrow`,
                },
                20 * 60,
            );
        }
    }, RAISED_AFTER_MS);
}

export const alertsDoors = {
    list: () => ({ alerts: [...alerts].sort((left, right) => Number(isOpenAlert(right)) - Number(isOpenAlert(left)) || left.expiresAt - right.expiresAt), now: Date.now() }),
    answer: ({ id, answer }) => {
        const alert = alerts.find((candidate) => candidate.id === id);
        if (alert === undefined) {
            return refuse(`This visit raised no alert.`);
        }
        if (!isOpenAlert(alert)) {
            return refuse(`Its time ran out.`, 409);
        }
        if (answer.kind === `hold`) {
            const held = { ...alert, expiresAt: Math.max(alert.expiresAt, Date.now() + 120 * SECOND) };
            change(id, held);
            return held;
        }
        if (answer.kind === `skip`) {
            change(id, { state: `skipped` });
            return { ...alert, state: `skipped` as const };
        }
        const answered = { ...alert, state: `answered` as const, answer: { choice: answer.choice, text: answer.text, at: Date.now() } };
        change(id, answered);
        setTimeout(
            () =>
                change(id, {
                    outcome:
                        script === `fails`
                            ? { ok: false, words: `X did not take the reply`, at: Date.now() }
                            : { ok: true, words: `Reply posted`, url: `https://x.com/`, at: Date.now() },
                }),
            CARRIED_OUT_AFTER_MS,
        );
        return answered;
    },
} satisfies Doors<`alerts`>;

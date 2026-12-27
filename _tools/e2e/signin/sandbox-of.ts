import { PrismaClient } from "@intentic/prisma";
import { sandboxIdFromToken, sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { type BrowserContext, expect, type Page } from "@playwright/test";
import { PrismaPg } from "@prisma/adapter-pg";
import { GOOGLE_BUTTON, type Person, signInToGoogle } from "./google.js";
import { ENV_GOOGLE_KEY, stackDatabase, stackUrls } from "./tier.js";

// A signed-in person with sandboxes of their own, for the tiers that open the real editor on a real daemon (../compat,
// ../copies).

const googleKey = (): string => {
    const key = process.env[ENV_GOOGLE_KEY];
    if (key === undefined) {
        throw new Error(`the sign-in stack's Google key is missing: run this through a config whose global setup boots it`);
    }
    return key;
};

export const signIn = async (context: BrowserContext, person: Person): Promise<Page> => {
    await signInToGoogle(context, person, googleKey());
    const page = await context.newPage();
    await page.goto(`${stackUrls().web}/login`);
    await page.getByRole(`button`, { name: GOOGLE_BUTTON }).click();
    await expect(page).not.toHaveURL(/\/login(?:[?#]|$)/u);
    return page;
};

export interface GivenSandbox {
    readonly id: string;
    readonly name: string;
    // Where its daemon is, and the token it was started with, so its /health names the id the editor checks for.
    readonly url: string;
    readonly connectToken: string;
}

/** The platform's row for a person's sandbox, as connecting one leaves it: owned by them, seen, and at its daemon. */
export const giveSandbox = async (person: Person, { id, name, url, connectToken }: GivenSandbox): Promise<void> => {
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: stackDatabase() }) });
    try {
        const owner = await prisma.user.findUniqueOrThrow({ where: { email: person.email } });
        await prisma.sandbox.create({
            data: {
                id,
                name,
                ownerId: owner.id,
                token: connectToken,
                tokenDigest: sha256Hex(connectToken),
                tunnelId: sandboxIdFromToken(connectToken) ?? ``,
                daemonUrl: url,
                lastSeenAt: new Date(),
            },
        });
    } finally {
        await prisma.$disconnect();
    }
};

// The sandbox's own sign-in, as an earlier one leaves it: the session the editor keeps per sandbox in this browser
// (sandboxSession.ts, `intentic.session.<id>`, inside the signed-in account's own drawer `intentic@<account>/`, which
// the browser's pointer `intentic.signedInAs` names). The daemon runs with its auth off, so the token is never checked; what is
// spared is the exchange (`POST /system/session`), which a daemon that verifies nobody refuses, and which the sign-in
// tier and the daemon's own suites cover. So it is a session the editor has nothing to ask about: far enough out not to
// be renewed for age, and bound to a device key already, or each page would try to bind it and be refused (the first
// runs against 1.475.0). This browser holds no such key, so its requests go unsigned, which this daemon never checks.
const SESSION_DAYS = 30;
export const keepSandboxSession = async (page: Page, person: Person, sandboxId: string): Promise<void> => {
    // All visits share this origin's storage. Seed it here, where storage is available, rather than in each blank tab.
    // A key outside the drawer is nobody's once one is open, and the editor would never read it.
    await page.evaluate(
        ({ key, session }) => {
            const account = localStorage.getItem(`intentic.signedInAs`);
            localStorage.setItem(account === null ? key : `intentic@${account}/${key}`, JSON.stringify(session));
        },
        {
            key: `intentic.session.${sandboxId}`,
            session: { token: `compat`, expiresAt: Date.now() + SESSION_DAYS * 86_400_000, email: person.email, bound: true },
        },
    );
};

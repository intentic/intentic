import { freeLaneOpen } from "./free-lane.js";

// Who may spend a free lane: a linked Google account, or a Gmail inbox a mailed code proved, once per inbox.

interface Person {
    readonly id: string;
    readonly email: string;
    readonly createdAt: Date;
    readonly emailVerified?: boolean;
    readonly google?: boolean;
}

const day = (n: number): Date => new Date(Date.UTC(2026, 11, n));

// The two reads the rule makes, over a list of people; the user read honours the filters it is asked with.
const database = (people: readonly Person[]) =>
    ({
        account: {
            count: async ({ where }: { where: { userId: string } }) => (people.find((person) => person.id === where.userId)?.google === true ? 1 : 0),
        },
        user: {
            findUnique: async ({ where }: { where: { id: string } }) => {
                const person = people.find((candidate) => candidate.id === where.id);
                return person === undefined ? null : { emailVerified: true, ...person };
            },
            findMany: async ({
                where,
            }: {
                where: { createdAt: { lt: Date }; AND: [{ email: { startsWith: string } }, { OR: { email: { endsWith: string } }[] }] };
            }) =>
                people.filter(
                    (person) =>
                        person.createdAt < where.createdAt.lt &&
                        person.email.toLowerCase().startsWith(where.AND[0].email.startsWith) &&
                        where.AND[1].OR.some((ending) => person.email.toLowerCase().endsWith(ending.email.endsWith)),
                ),
        },
    }) as never;

const open = (people: readonly Person[], id: string): Promise<boolean> => freeLaneOpen(database(people), id);

describe(`freeLaneOpen`, () => {
    it.each<[boolean, string, Partial<Person>]>([
        [true, `ada@acme.test`, { google: true }],
        [true, `ada.lovelace@gmail.com`, {}],
        [true, `ada@googlemail.com`, {}],
        [false, `ada@acme.test`, {}],
        [false, `ada@notgmail.com`, {}],
        // Nobody proved the inbox.
        [false, `ada@gmail.com`, { emailVerified: false }],
    ])(`is %s for %s %j`, async (opens, email, over) => {
        expect(await open([{ id: `a`, email, createdAt: day(1), ...over }], `a`)).toBe(opens);
    });

    it(`gives one inbox one lane, the earliest account's, however the address is spelled`, async () => {
        const people: Person[] = [
            { id: `first`, email: `ada.lovelace@gmail.com`, createdAt: day(1) },
            { id: `dots`, email: `a.d.a.lovelace@gmail.com`, createdAt: day(2) },
            { id: `tag`, email: `adalovelace+two@googlemail.com`, createdAt: day(3) },
            { id: `other`, email: `adam@gmail.com`, createdAt: day(4) },
        ];
        expect(await Promise.all(people.map((person) => open(people, person.id)))).toEqual([true, false, false, true]);
    });

    it(`leaves the lane with a Google sign-in that already holds the inbox`, async () => {
        const people: Person[] = [
            { id: `google`, email: `ada@gmail.com`, createdAt: day(1), google: true },
            { id: `code`, email: `a.da@gmail.com`, createdAt: day(2) },
        ];
        expect(await open(people, `code`)).toBe(false);
    });
});

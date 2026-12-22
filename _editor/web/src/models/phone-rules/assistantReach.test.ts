import { phoneKeptFrom, withPhone } from "./assistantReach";

const guided = { agents: `home`, assistants: [`guide`] } as const;
const access = (capabilities: string[] | undefined) => ({ id: `guide`, roles: [`guide`], ...(capabilities === undefined ? {} : { credentials: { capabilities, secrets: [] } }) });

describe(`phoneKeptFrom`, () => {
    it(`reads the access of the role an assistant was given, never its person's`, () => {
        const mine = { ...guided, assistants: [`guide`], credentials: { capabilities: [], secrets: [] } };
        expect(phoneKeptFrom(mine, [access([`phone-ana`])], `phone-ana`)).toBeUndefined();
        expect(phoneKeptFrom(mine, [access(undefined)], `phone-ana`)).toBeUndefined();
        expect(phoneKeptFrom(mine, [access([`mail`])], `phone-ana`)).toEqual({ by: `role`, profile: access([`mail`]) });
    });

    it(`reads the person's own access where no role stands in for it`, () => {
        const credentials = { capabilities: [`mail`], secrets: [] };
        expect(phoneKeptFrom({ agents: `run`, credentials }, [], `phone-ana`)).toEqual({ by: `person` });
        expect(phoneKeptFrom({ agents: `home`, assistants: [`guide`], credentials }, [], `phone-ana`)).toEqual({ by: `person` });
        expect(phoneKeptFrom({ agents: `run` }, [], `phone-ana`)).toBeUndefined();
        expect(phoneKeptFrom({ agents: `off`, credentials }, [], `phone-ana`)).toBeUndefined();
    });

    it(`adds the phone to what an access names`, () => {
        expect(withPhone(access([`mail`]), `phone-ana`).credentials).toEqual({ capabilities: [`mail`, `phone-ana`], secrets: [] });
        expect(withPhone(access(undefined), `phone-ana`)).toEqual(access(undefined));
    });
});

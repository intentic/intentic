import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { PickEntry } from "../../../../components/pick/multiPick";
import { connectionMarks, namesPicked, providerMarks } from "./reachFacets";

const connection = (id: string, family: string | undefined) => ({ id, family, service: family, logo: undefined, icon: `globe` });
const lit = (marks: readonly { readonly key: string; readonly on: boolean }[]): string[] => marks.filter((mark) => mark.on).map((mark) => mark.key);

const ENTRIES: readonly PickEntry[] = [
    {
        family: `claude`,
        label: `Claude`,
        lead: `claude:a`,
        options: [
            { value: `claude:a`, label: `Work` },
            { value: `claude:b`, label: `Home` },
        ],
    },
    { value: `codex:c`, label: `Team plan` },
];
const PROVIDER_OF = new Map<string, AgentProvider>([
    [`claude:a`, `claude`],
    [`claude:b`, `claude`],
    [`codex:c`, `codex`],
]);

describe(`a facet's marks`, () => {
    it(`draws a service once, lit while any of its accounts is held`, () => {
        const all = [
            connection(`reddit-work`, `Reddit`),
            connection(`github`, `GitHub`),
            connection(`reddit-home`, `Reddit`),
            connection(`gone`, undefined),
        ];
        expect(connectionMarks(all, [`reddit-home`]).map((mark) => mark.key)).toEqual([`Reddit`, `GitHub`, `gone`]);
        expect(lit(connectionMarks(all, [`reddit-home`]))).toEqual([`Reddit`]);
        expect(lit(connectionMarks(all, undefined))).toEqual([`Reddit`, `GitHub`, `gone`]);
        expect(lit(connectionMarks(all, []))).toEqual([]);
    });

    it(`draws a provider once, lit while any of its accounts is held`, () => {
        const label = (provider: AgentProvider): string => provider;
        expect(lit(providerMarks(ENTRIES, PROVIDER_OF, label, [`claude:b`]))).toEqual([`claude`]);
        expect(lit(providerMarks(ENTRIES, PROVIDER_OF, label, undefined))).toEqual([`claude`, `codex`]);
    });

    it(`names what is picked by its label, and keeps an account that is gone by its id`, () => {
        expect(namesPicked(ENTRIES, [`claude:b`, `codex:c`, `claude:old`])).toBe(`Home, Team plan, claude:old`);
    });
});

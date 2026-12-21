import { t } from "@intentic/ui/i18n";

// What a workspace with none of the reader's own code can start on: three one-click examples from different worlds
// (business, personal, toy) rather than variations on one theme. Like every starter, pressing one fills the composer
// rather than sending, so editing it is what makes it the user's own.
export interface BuildIdea {
    readonly label: string;
    readonly idea: string;
}

export const buildIdeas = (): readonly BuildIdea[] => [
    {
        label: t(`agents.buildIdeas.pageMyBusiness`),
        idea: `Make a one-page site for a small coffee roastery: what we sell, where to find us, and how to get in touch.`,
    },
    {
        label: t(`agents.buildIdeas.personalProfile`),
        idea: `Make a personal homepage for me: a short introduction, what I work on, and links to find me elsewhere.`,
    },
    {
        label: t(`agents.buildIdeas.somethingPlayful`),
        idea: `Make a small browser game I can play with the keyboard, with a score and a restart button.`,
    },
];

// The idea, and where it goes: one page in `public/`, which the sandbox serves at its own address, so the first thing an
// agent makes can be opened with nothing installed or started. Said in the prompt because that address is public.
// (2026-12-21) Two sentences where there were four numbered rules, written for the free trial's small model: a newcomer
// pressing "A small browser game" had a screen of instructions land in the composer to read before they could send it.
export const buildPrompt = (idea: string): string =>
    `${idea}\n\nMake it one self-contained page, public/index.html. Anyone can open it at this sandbox's public address.`;

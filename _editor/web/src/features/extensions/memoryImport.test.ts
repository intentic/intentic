import { mergeMemory } from "./memoryImport";

const START = `<!-- intentic:imported-memory:start -->`;
const END = `<!-- intentic:imported-memory:end -->`;
const block = (memory: string): string => `${START}\n## Imported memory\n\n${memory}\n${END}`;

it.each([
    [`an empty file`, ``, `${block(`New.`)}\n`],
    [`a file with notes of its own`, `# Notes\n\nBuild with pnpm.`, `# Notes\n\nBuild with pnpm.\n\n${block(`New.`)}\n`],
    [`an earlier import, replaced where it stands`, `# Notes\n\n${block(`Old.`)}\n\nAfter.\n`, `# Notes\n\n${block(`New.`)}\n\nAfter.\n`],
    [`an earlier import cut short`, `# Notes\n\n${START}\nhalf-written`, `# Notes\n\n${block(`New.`)}`],
    [`a stray end marker above the block`, `${END}\n${block(`Old.`)}\nAfter.`, `${END}\n${block(`New.`)}\nAfter.`],
])(`merges imported memory into %s, keeping everything outside its block`, (_name, existing, merged) => {
    expect(mergeMemory(existing, ` New.\n`)).toBe(merged);
});

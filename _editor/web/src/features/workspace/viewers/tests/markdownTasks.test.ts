import { toggleTaskCheckbox } from "../markdownTasks";

const plan = `# Plan\n\n- [ ] first\n- [x] second\n`;

// The index is the checkbox's place in the rendered list, so what the renderer draws as one is what has to be counted.
it.each([
    [`ticks the box clicked`, plan, 0, `# Plan\n\n- [x] first\n- [x] second\n`],
    [`unticks it`, plan, 1, `# Plan\n\n- [ ] first\n- [ ] second\n`],
    [`counts nested and numbered items`, `- [ ] top\n    - [ ] nested\n\n1. [ ] numbered\n`, 2, `- [ ] top\n    - [ ] nested\n\n1. [x] numbered\n`],
    [`leaves brackets that are prose alone`, `An array like [ ] is no box.\n\n- [ ] this is\n`, 0, `An array like [ ] is no box.\n\n- [x] this is\n`],
    [`changes nothing when the box is not there`, plan, 9, undefined],
    [`changes nothing for a box the list does not hold`, plan, -1, undefined],
])(`%s`, (_, source, index, ticked) => {
    expect(toggleTaskCheckbox(source, index)).toBe(ticked);
});

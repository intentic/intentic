// The brief the Environment card's "Move to Nix" press opens an agent with (NixMigrationOffer.vue). Moving a block out of
// the image is judgment (which packages, which licences, whether the workspace still builds), so an agent does it, held
// by the daemon's own check: `environment retire` refuses while the profile does not give what the block gave
// (the daemon's environment/nix/nix-coverage.ts). In English, as every brief an agent is opened with is.

/** The opening message for an agent that moves `blocks` (the custom section's block names) into the Nix profile. Pure. */
export const nixMigrationPrompt = (blocks: readonly string[]): string =>
    [
        `Move this sandbox's environment from its image to its Nix profile, following the environment skill's "Moving overlay blocks to Nix" section.`,
        `The blocks that could move: ${blocks.join(`, `)}. Start with \`environment retire --check\`, which says what each one gives and what the profile already covers.`,
        `For each block: add what replaces it with \`environment nix add\`, check that the workspace's own builds and tests still pass with the profile's tools, then ask to take the block out with \`environment retire <block> --by <attrs>\`. Record a block that has to stay in the image (the skill says which kinds) with \`environment retire <block> --keep --why "…"\`.`,
        `Tell me which licences you accepted, what stays in the image and why, and whether a rebuild is still mine to start.`,
    ].join(`\n\n`);

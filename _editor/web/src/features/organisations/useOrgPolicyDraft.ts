import type { OrgDetail } from "@intentic/api-contract";
import { PRESET_GROUPS } from "@intentic/sandbox-contract/schemas/compliance";
import { ORG_SECTIONS, type OrgPolicyRules, type OrgTerminal, orgPinnedGroups, orgSectionMode } from "@intentic/sandbox-contract/schemas/organisation";
import { computed, reactive, shallowRef, toRefs, watch } from "vue";

const copy = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

// What the controls show for a policy; compared whole, so a control added here is one the draft counts as an edit.
const controlsOf = ({ policy }: OrgDetail) => ({
    draft: ORG_SECTIONS.map((section) => ({ section, mode: orgSectionMode(policy, section) })),
    pins: PRESET_GROUPS.map((group) => ({ group, pinned: orgPinnedGroups(policy).includes(group) })),
    membersOnly: policy.membersOnly === true,
    terminal: policy.terminal ?? (`full-access` as const satisfies OrgTerminal as OrgTerminal),
    profiles: copy(policy.profiles),
    ceiling: copy(policy.ceiling),
    phoneRules: copy(policy.phoneRules ?? []),
});

// A policy draft belongs to the edition it was edited from. Member and sandbox changes also return OrgDetail, so
// their newer edition must never be paired with controls still showing an older policy: that bypasses the platform's
// conflict check. Clean controls follow new answers; unsaved edits retain their original edition until saved.
export const useOrgPolicyDraft = (org: () => OrgDetail) => {
    const base = shallowRef(org());
    const controls = reactive(controlsOf(base.value));
    const dirty = computed(() => JSON.stringify(controls) !== JSON.stringify(controlsOf(base.value)));
    const rules = computed(() => {
        const { profiles, ceiling, phoneRules, draft, pins, membersOnly, terminal } = controls;
        // Rules this page has no control for (private conversations) are saved as they stand, never dropped by a save.
        const { sections: _s, preset: _p, membersOnly: _m, terminal: _t, profiles: _r, ceiling: _c, phoneRules: _h, ...kept } = base.value.policy;
        const sections: OrgPolicyRules[`sections`] = Object.fromEntries(draft.filter((row) => row.mode !== `open`).map((row) => [row.section, row.mode]));
        const preset = pins.filter((row) => row.pinned).map((row) => row.group);
        return {
            ...copy(kept),
            ...(profiles !== undefined && { profiles }),
            ...(ceiling !== undefined && { ceiling }),
            ...(phoneRules.length > 0 && { phoneRules: [...phoneRules] }),
            sections,
            ...(preset.length > 0 && { preset }),
            ...(membersOnly && { membersOnly: true }),
            ...(terminal !== `full-access` && { terminal }),
        };
    });
    const accept = (detail: OrgDetail): void => {
        base.value = detail;
        Object.assign(controls, controlsOf(detail));
    };
    watch(org, (detail) => {
        if (!dirty.value) {
            accept(detail);
        }
    });
    return { ...toRefs(controls), dirty, rules, expectedVersion: computed(() => base.value.policyVersion), accept };
};

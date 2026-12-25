<script setup lang="ts">
import { Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { BuiltInRoleView } from "../../../models/sandbox/roles/builtInRoles";

// An open built-in role (All accounts, No accounts), in the place a card's editor opens: what it reaches and what wears
// it without picking it, so "who does this run act as" has an answer on this page even for a chat or an automation that
// picked no one. Read-only: built-ins are constants, not cards, so there is nothing to rename or save.

const { role } = defineProps<{ role: BuiltInRoleView }>();
const t = useT();
</script>

<template>
    <RowGroup :label="role.label">
        <Row icon="user" :title="t(`sandbox.roleForm.speaks`)" :description="role.note" />
        <Row icon="users" :title="t(`sandbox.builtInRoles.wornBy`)" :description="role.when" />
        <RowNote icon="lock">{{ t(`sandbox.builtInRoles.readOnly`) }}</RowNote>
    </RowGroup>
</template>

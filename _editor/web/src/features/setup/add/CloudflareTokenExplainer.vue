<script setup lang="ts">
import { Icon, InfoHint, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { AREA_GOOD, ARROW, BOX_GOOD, LANE } from "../../../components/explainerAtoms";

// The (i) above the Cloudflare token field when the reader brings their own zone: why a token at all. The answer is a
// direction: the server dials out to Cloudflare through a tunnel and the browser meets it there, so no port on the
// server ever listens. Then what the token is for, one scope a line, in the scopes ic's preflight checks it for
// (_hosts/ic/src/cloudflare.rs: Zone:Read, DNS:Edit, Cloudflare Tunnel:Edit). Scope names are Cloudflare's, not ours.

const t = useT();

const SCOPES = computed(
    () =>
        [
            { scope: `Zone:Read`, does: t(`setup.addSandbox.tokenExplainer.findsZone`) },
            { scope: `DNS:Edit`, does: t(`setup.addSandbox.tokenExplainer.namesAddress`) },
            { scope: `Cloudflare Tunnel:Edit`, does: t(`setup.addSandbox.tokenExplainer.opensTunnel`) },
        ] as const,
);

// A place in the picture: its glyph over its name, so three of them fit a phone's width.
const NODE = `flex min-w-0 flex-col items-center gap-1 rounded-md border px-1.5 py-1.5 text-center text-2xs leading-tight`;
const SCOPE = `inline-flex shrink-0 items-center rounded-md border border-line bg-card px-1.5 py-0.5 font-mono text-[0.625rem] leading-tight text-content`;
</script>

<template>
    <InfoHint :label="t(`views.words.whyCloudflareApiToken`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`setup.addSandbox.tokenExplainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Browser, Cloudflare, the tunnel, the server: the tunnel's arrow points away from the server. -->
                <div class="grid grid-cols-[minmax(0,auto)_auto_minmax(0,auto)_minmax(2.5rem,1fr)_minmax(0,auto)] items-center gap-x-1.5">
                    <span :class="NODE" class="border-line bg-card text-content"
                        ><Icon name="browsers" class="text-sm text-subtle" />{{ t(`setup.addSandbox.tokenExplainer.browser`) }}</span
                    >
                    <Icon name="arrow-right" :class="ARROW" />
                    <span :class="[NODE, AREA_GOOD]"><Icon name="cloud" class="text-sm" />Cloudflare</span>
                    <span class="flex min-w-0 flex-col items-center gap-0.5 text-[0.625rem] leading-none" :class="toneInk(`success`)">
                        <span class="truncate">{{ t(`setup.addSandbox.tokenExplainer.tunnel`) }}</span>
                        <span class="flex w-full items-center">
                            <Icon name="arrow-left" class="-me-1 shrink-0" />
                            <span class="h-1.5 flex-1 rounded-full border border-current/40 bg-current/15" />
                        </span>
                        <span class="truncate text-subtle">{{ t(`setup.addSandbox.tokenExplainer.dialsOut`) }}</span>
                    </span>
                    <span :class="NODE" class="border-line bg-card text-content"
                        ><Icon name="server" class="text-sm text-subtle" />{{ t(`setup.addSandbox.tokenExplainer.server`) }}</span
                    >
                </div>
                <!-- Under the server: what that buys. -->
                <span class="flex justify-end">
                    <span :class="BOX_GOOD"><Icon name="lock" />{{ t(`views.words.noOpenPorts`) }}</span>
                </span>
            </figure>

            <!-- What the token is for: each scope it needs and the one job that scope does. -->
            <div class="flex flex-col gap-1.5">
                <span :class="LANE" class="flex items-center gap-1"><Icon name="key" />{{ t(`setup.addSandbox.tokenExplainer.tokenMay`) }}</span>
                <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1">
                    <template v-for="row in SCOPES" :key="row.scope">
                        <span :class="SCOPE">{{ row.scope }}</span>
                        <span class="min-w-0 leading-snug text-muted">{{ row.does }}</span>
                    </template>
                </div>
            </div>
        </div>
    </InfoHint>
</template>

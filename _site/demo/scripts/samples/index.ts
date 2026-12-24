import type { Samples } from "../smoke-daemon.ts";
import { type SampleFixtures, sampleContext } from "./context.ts";
import { accessProfilesSamples } from "./accessProfiles.samples.ts";
import { accountsSamples } from "./accounts.samples.ts";
import { activitySamples } from "./activity.samples.ts";
import { agentSamples } from "./agent.samples.ts";
import { agentsSamples } from "./agents.samples.ts";
import { alertsSamples } from "./alerts.samples.ts";
import { approvalsSamples } from "./approvals.samples.ts";
import { areasSamples } from "./areas.samples.ts";
import { audioSamples } from "./audio.samples.ts";
import { cameraSamples } from "./camera.samples.ts";
import { auditSamples } from "./audit.samples.ts";
import { browserSamples } from "./browser.samples.ts";
import { automationsSamples } from "./automations.samples.ts";
import { blocksSamples } from "./blocks.samples.ts";
import { capabilitiesSamples } from "./capabilities.samples.ts";
import { ciSamples } from "./ci.samples.ts";
import { complianceSamples } from "./compliance.samples.ts";
import { deviceBatchesSamples } from "./deviceBatches.samples.ts";
import { diffSamples } from "./diff.samples.ts";
import { endpointsSamples } from "./endpoints.samples.ts";
import { extensionsSamples } from "./extensions.samples.ts";
import { gitSamples } from "./git.samples.ts";
import { guardrailsSamples } from "./guardrails.samples.ts";
import { historySamples } from "./history.samples.ts";
import { hubSamples } from "./hub.samples.ts";
import { logsSamples } from "./logs.samples.ts";
import { loopsSamples } from "./loops.samples.ts";
import { nativeAppsSamples } from "./nativeApps.samples.ts";
import { needsSamples } from "./needs.samples.ts";
import { notesSamples } from "./notes.samples.ts";
import { netdiskSamples } from "./netdisk.samples.ts";
import { bookmarksSamples } from "./bookmarks.samples.ts";
import { offloadSamples } from "./offload.samples.ts";
import { orgSamples } from "./org.samples.ts";
import { pagesSamples } from "./pages.samples.ts";
import { panelsSamples } from "./panels.samples.ts";
import { rolesSamples } from "./roles.samples.ts";
import { portsSamples } from "./ports.samples.ts";
import { privacySamples } from "./privacy.samples.ts";
import { providersSamples } from "./providers.samples.ts";
import { publicSamples } from "./public.samples.ts";
import { pushSamples } from "./push.samples.ts";
import { runsSamples } from "./runs.samples.ts";
import { remoteSamples } from "./remote.samples.ts";
import { safetySamples } from "./safety.samples.ts";
import { sandboxBackupsSamples } from "./sandboxBackups.samples.ts";
import { sandboxMovesSamples } from "./sandboxMoves.samples.ts";
import { secretsSamples } from "./secrets.samples.ts";
import { servicesSamples } from "./services.samples.ts";
import { sessionsSamples } from "./sessions.samples.ts";
import { settingsSamples } from "./settings.samples.ts";
import { shareSamples } from "./share.samples.ts";
import { shareLinksSamples } from "./shareLinks.samples.ts";
import { sealSamples } from "./seal.samples.ts";
import { skillsSamples } from "./skills.samples.ts";
import { systemSamples } from "./system.samples.ts";
import { translatorSamples } from "./translator.samples.ts";
import { undertakingsSamples } from "./undertakings.samples.ts";
import { usageSamples } from "./usage.samples.ts";
import { vpnSamples } from "./vpn.samples.ts";
import { workflowsSamples } from "./workflows.samples.ts";
import { workspaceSamples } from "./workspace.samples.ts";
import { accountSamples } from "./account.samples.ts";
import { arrivalsSamples } from "./arrivals.samples.ts";
import { bundlesSamples } from "./bundles.samples.ts";
import { contactsSamples } from "./contacts.samples.ts";
import { controlTokensSamples } from "./controlTokens.samples.ts";
import { definitionSamples } from "./definition.samples.ts";
import { desktopSyncSamples } from "./desktopSync.samples.ts";
import { directorySamples } from "./directory.samples.ts";
import { enginesSamples } from "./engines.samples.ts";
import { environmentSamples } from "./environment.samples.ts";
import { identitySamples } from "./identity.samples.ts";
import { membersSamples } from "./members.samples.ts";
import { messagesSamples } from "./messages.samples.ts";
import { passkeysSamples } from "./passkeys.samples.ts";
import { peersSamples } from "./peers.samples.ts";
import { phoneRulesSamples } from "./phoneRules.samples.ts";
import { signInSamples } from "./signIn.samples.ts";
import { speechSamples } from "./speech.samples.ts";

// One input per served procedure, as the editor hands it to its client, built per group in scripts/samples/<group>.samples.ts so
// each area's inputs sit beside nothing else. Ids and records come from the fixture itself (context.ts).
export const samplesOf = (fixtures: SampleFixtures, now: number): Samples => {
    const context = sampleContext(fixtures, now);
    return {
        system: systemSamples(context),
        browser: browserSamples(context),
        agents: agentsSamples(context),
        alerts: alertsSamples(context),
        agent: agentSamples(context),
        sessions: sessionsSamples(context),
        workspace: workspaceSamples(context),
        git: gitSamples(context),
        diff: diffSamples(context),
        accounts: accountsSamples(context),
        translator: translatorSamples(context),
        providers: providersSamples(context),
        endpoints: endpointsSamples(context),
        settings: settingsSamples(context),
        safety: safetySamples(context),
        guardrails: guardrailsSamples(context),
        compliance: complianceSamples(context),
        privacy: privacySamples(context),
        vpn: vpnSamples(context),
        remote: remoteSamples(context),
        audio: audioSamples(context),
        camera: cameraSamples(context),
        offload: offloadSamples(context),
        runs: runsSamples(context),
        nativeApps: nativeAppsSamples(context),
        ci: ciSamples(context),
        automations: automationsSamples(context),
        blocks: blocksSamples(context),
        workflows: workflowsSamples(context),
        loops: loopsSamples(context),
        capabilities: capabilitiesSamples(context),
        skills: skillsSamples(context),
        roles: rolesSamples(context),
        audit: auditSamples(context),
        org: orgSamples(context),
        areas: areasSamples(context),
        accessProfiles: accessProfilesSamples(context),
        services: servicesSamples(context),
        usage: usageSamples(context),
        secrets: secretsSamples(context),
        needs: needsSamples(context),
        ports: portsSamples(context),
        panels: panelsSamples(context),
        extensions: extensionsSamples(context),
        notes: notesSamples(context),
        approvals: approvalsSamples(context),
        activity: activitySamples(context),
        history: historySamples(context),
        netdisk: netdiskSamples(context),
        bookmarks: bookmarksSamples(context),
        pages: pagesSamples(context),
        public: publicSamples(context),
        push: pushSamples(context),
        share: shareSamples(context),
        shareLinks: shareLinksSamples(context),
        seal: sealSamples(context),
        hub: hubSamples(context),
        sandboxMoves: sandboxMovesSamples(context),
        sandboxBackups: sandboxBackupsSamples(context),
        deviceBatches: deviceBatchesSamples(context),
        undertakings: undertakingsSamples(context),
        logs: logsSamples(context),
        account: accountSamples(context),
        arrivals: arrivalsSamples(context),
        bundles: bundlesSamples(context),
        contacts: contactsSamples(context),
        controlTokens: controlTokensSamples(context),
        definition: definitionSamples(context),
        desktopSync: desktopSyncSamples(context),
        directory: directorySamples(context),
        engines: enginesSamples(context),
        environment: environmentSamples(context),
        identity: identitySamples(context),
        members: membersSamples(context),
        messages: messagesSamples(context),
        passkeys: passkeysSamples(context),
        peers: peersSamples(context),
        phoneRules: phoneRulesSamples(context),
        signIn: signInSamples(context),
        speech: speechSamples(context),
    };
};

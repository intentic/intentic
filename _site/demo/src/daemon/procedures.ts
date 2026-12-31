import type { FixtureRouter } from "@intentic/contract-serve";
import { accessDoors } from "../fixture/access";
import { secretDoors } from "./account/secrets";
import { skillDoors } from "./extensions/skills";
import { accountDoors } from "./account/account.handler";
import { accountsDoors } from "./account/accounts.handler";
import { activityDoors } from "./board/activity.handler";
import { agentDoors } from "./board/agent.handler";
import { agentsDoors } from "./board/agents.handler";
import { approvalsDoors } from "./board/approvals.handler";
import { audioDoors } from "./audio/audio.handler";
import { cameraDoors } from "./camera/camera.handler";
import { auditDoors } from "./account/audit.handler";
import { automationsDoors, blocksDoors } from "./board/automations.handler";
import { capabilitiesDoors } from "./account/capabilities.handler";
import { ciDoors } from "./board/ci.handler";
import { complianceDoors } from "./account/compliance.handler";
import { computerFilesDoors } from "./machine/files/computerFiles.handler";
import { diffDoors } from "./git/diff.handler";
import { endpointsDoors } from "./account/endpoints.handler";
import { extensionsDoors } from "./extensions/extensions.handler";
import { gitDoors } from "./git/git.handler";
import { guardrailsDoors } from "./account/guardrails.handler";
import { historyDoors } from "./git/history.handler";
import { hubDoors } from "./account/hub.handler";
import { logsDoors } from "./machine/logs.handler";
import { backlogsDoors } from "./board/backlogs.handler";
import { findingsDoors } from "./board/findings.handler";
import { loopsDoors } from "./board/loops.handler";
import { alertsDoors } from "./alerts/alerts.handler";
import { needsDoors } from "./board/needs.handler";
import { notesDoors } from "./extensions/notes.handler";
import { nativeAppsDoors } from "./apps/nativeApps.handler";
import { netdiskDoors } from "./machine/netdisk.handler";
import { bookmarksDoors } from "./machine/bookmarks.handler";
import { browserDoors } from "./machine/browserTools";
import { offloadDoors } from "./machine/offload.handler";
import { orgDoors } from "./account/org.handler";
import { pagesDoors } from "./board/pages.handler";
import { panelsDoors } from "./extensions/panels.handler";
import { rolesDoors } from "./extensions/roles.handler";
import { phoneRulesDoors } from "./machine/phoneRules.handler";
import { portsDoors } from "./machine/ports.handler";
import { privacyDoors } from "./account/privacy.handler";
import { providersDoors } from "./account/providers.handler";
import { publicDoors } from "./extensions/public.handler";
import { pushDoors } from "./machine/push.handler";
import { remoteDoors } from "./machine/remote.handler";
import { runsDoors } from "./board/runs.handler";
import { safetyDoors } from "./account/safety.handler";
import { sandboxMovesDoors } from "./moves/sandboxMoves.handler";
import { secondHostDoors } from "./moves/secondHost.handler";
import { sandboxBackupsDoors } from "./backups/sandboxBackups.handler";
import { deviceBatchesDoors } from "./batches/deviceBatches.handler";
import { undertakingsDoors } from "./undertakings/undertakings.handler";
import { sessionsDoors } from "./board/sessions.handler";
import { settingsDoors } from "./account/settings.handler";
import { downloadsDoors, sendsDoors } from "./sends/sends.handler";
import { shareDoors } from "./extensions/share.handler";
import { shareLinksDoors } from "./extensions/share-links.handler";
import { sealDoors } from "./seal/seal.handler";
import {
    arrivalsDoors,
    bundlesDoors,
    definitionDoors,
    desktopSyncDoors,
    enginesDoors,
    environmentDoors,
    peersDoors,
    speechDoors,
} from "./machine/machine.handler";
import { copiesDoors } from "./copies/copies.handler";
import { liveCallsDoors } from "./calls/liveCalls.handler";
import { contactsDoors, directoryDoors, identityDoors, messagesDoors } from "./s2s/s2s.handler";
import { membersDoors } from "./account/members.handler";
import { controlTokensDoors, passkeysDoors, signInDoors } from "./account/signIn.handler";
import { systemDoors } from "./machine/system.handler";
import { translatorDoors } from "./account/translator.handler";
import { usageDoors } from "./account/usage.handler";
import { vpnDoors } from "./machine/vpn.handler";
import { workflowsDoors } from "./board/workflows.handler";
import { workspaceDoors } from "./workspace/workspace.handler";

// THE FIXTURE DAEMON'S PROCEDURES, assembled: each contract group is answered in <area>/<group>.handler.ts (or, for the
// stores shared with other seams, in the module that holds that store), and this table only names them.
// Every procedure the fixture serves; an empty-but-real area answers its contract's empty shape, not a 404.
export const procedures = {
    system: systemDoors,
    // Carrying a sandbox between two of the demo's computers: the gate's plan, then the move (sandboxMoves.handler.ts).
    sandboxMoves: sandboxMovesDoors,
    // Naming the computer that takes it over if its own is lost (secondHost.handler.ts).
    secondHost: secondHostDoors,
    // A computer's backups onto a folder, its recovery kit, a restore and its daily round (sandboxBackups.handler.ts).
    sandboxBackups: sandboxBackupsDoors,
    // Copying from another of the account's sandboxes (copies/copies.handler.ts).
    copies: copiesDoors,
    // One verb over several of a computer's sandboxes, each run as a single press is (deviceBatches.handler.ts).
    deviceBatches: deviceBatchesDoors,
    // Long work a page started, kept here so a reload finds it going: claimed, reported, settled, or let go when its
    // lease runs out (undertakings.handler.ts).
    undertakings: undertakingsDoors,
    agents: agentsDoors,
    agent: agentDoors,
    sessions: sessionsDoors,
    workspace: workspaceDoors,
    git: gitDoors,
    diff: diffDoors,
    accounts: accountsDoors,
    translator: translatorDoors,
    providers: providersDoors,
    endpoints: endpointsDoors,
    settings: settingsDoors,
    safety: safetyDoors,
    // What the sandbox stops for: the posture, the answers set apart from it, and the payment cap (guardrails.handler.ts).
    guardrails: guardrailsDoors,
    privacy: privacyDoors,
    compliance: complianceDoors,
    vpn: vpnDoors,
    offload: offloadDoors,
    runs: runsDoors,
    // Programs with a window in the sandbox and on the owner's computers, and the catalog (apps/nativeApps.handler.ts).
    nativeApps: nativeAppsDoors,
    ci: ciDoors,
    automations: automationsDoors,
    // Whom no agent is started on by itself, kept and lifted for real (board/automations.handler.ts).
    blocks: blocksDoors,
    workflows: workflowsDoors,
    loops: loopsDoors,
    // Long lists worked through in batches, and the problems found that wait for the night (board/backlogs.ts).
    backlogs: backlogsDoors,
    findings: findingsDoors,
    capabilities: capabilitiesDoors,
    skills: skillDoors,
    roles: rolesDoors,
    audit: auditDoors,
    org: orgDoors,
    ...accessDoors,
    members: membersDoors,
    usage: usageDoors,
    // The values a person keeps and the rules on each, answered for real against the fixture store (daemon/secrets.ts).
    secrets: secretDoors,
    needs: needsDoors,
    // The notes agents look up when they need one, and which conversations opened each (extensions/notes.handler.ts).
    notes: notesDoors,
    alerts: alertsDoors,
    ports: portsDoors,
    panels: panelsDoors,
    extensions: extensionsDoors,
    approvals: approvalsDoors,
    activity: activityDoors,
    history: historyDoors,
    netdisk: netdiskDoors,
    bookmarks: bookmarksDoors,
    // What the visitor's own browser window does besides its pages (machine/browserTools.ts).
    browser: browserDoors,
    pages: pagesDoors,
    public: publicDoors,
    push: pushDoors,
    // A person's screen and terminals on the owner's PC (machine/remote.handler.ts).
    remote: remoteDoors,
    // The PC's sound as the sandbox hears it, and the listening sessions transcribing it (audio/audio.handler.ts).
    audio: audioDoors,
    // The PC's cameras as the sandbox sees them, and the watching sessions keeping their frames (camera/camera.handler.ts).
    camera: cameraDoors,
    // What Ada keeps on her computers, listed, searched and opened (machine/files/homes.ts).
    computerFiles: computerFilesDoors,
    share: shareDoors,
    // Shared as a link to a sealed copy, kept by the platform or by this sandbox itself (share-links.ts).
    shareLinks: shareLinksDoors,
    // Private conversations: who reads whose, and the ways into one (seal/seal.handler.ts).
    seal: sealDoors,
    // Connections kept on the owner's computer for their other sandboxes, and taken from there (hub.handler.ts).
    hub: hubDoors,
    logs: logsDoors,
    // The ways in: passkeys, signed-in browsers and programs' tokens (account/signIn.handler.ts).
    passkeys: passkeysDoors,
    signIn: signInDoors,
    controlTokens: controlTokensDoors,
    // The sandbox's own machine: engines, image, moving out and in, speech (machine/machine.handler.ts).
    engines: enginesDoors,
    environment: environmentDoors,
    bundles: bundlesDoors,
    definition: definitionDoors,
    arrivals: arrivalsDoors,
    speech: speechDoors,
    peers: peersDoors,
    phoneRules: phoneRulesDoors,
    desktopSync: desktopSyncDoors,
    // Contacts and messages between sandboxes (s2s/s2s.handler.ts), and the owner's account across theirs.
    identity: identityDoors,
    directory: directoryDoors,
    contacts: contactsDoors,
    messages: messagesDoors,
    // Files sent elsewhere by "Send to…", and everything that arrived (sends/sends.handler.ts).
    sends: sendsDoors,
    downloads: downloadsDoors,
    // Voice and video with a contact, whose end of it is in this page too (calls/liveCalls.handler.ts).
    liveCalls: liveCallsDoors,
    account: accountDoors,
} satisfies FixtureRouter;

# The Google Play listing, field by field

What Play Console asks for about `dev.intentic.app`, written out so submitting is copying. It describes the `play`
flavor only: the `direct` one is not on Google Play. Keep this file and the console in step.

The account is "intentic" (personal, id 7048067852242117419). `mobile-release.yml` uploads bundles; everything below is
entered by hand.

## Create app

| Field | Value |
| --- | --- |
| App name | `intentic` |
| Package name | `dev.intentic.app` (permanent) |
| Default language | English (United States) |
| App or game | App |
| Free or paid | Free (a free app can never become a paid one) |

## Store settings

- **Category**: Productivity
- **Website**: <https://intentic.dev>
- **Privacy policy**: <https://intentic.dev/privacy/>

## Main store listing

### Short description (80 characters max)

```
Shared AI agents. Give them work, answer their questions, approve the result.
```

### Full description (4,000 characters max)

```
Shared AI agents. Your team can automate routine work, organize files and build apps with your Claude, Codex, Gemini or Grok plan.

intentic for Android is where you follow that work from your phone. Your agents run in a sandbox, on your computer or in the cloud. They keep running when you put the phone away.

SEE WHO NEEDS YOU
• One board shows every agent: waiting for you, working or finished
• Answer a question, approve a plan or allow a command right on its card
• Notifications carry the same buttons, so a short answer takes one press

START WORK FROM ANYWHERE
• Write or dictate a task and send it to a new agent
• Share a link, a photo or a file from another app into a task
• Pick the model and how hard it thinks

REVIEW BEFORE IT LANDS
• Read the whole conversation, with code, tables and tool output
• See what an agent changed, then land it or send it back
• Open your files, changes and running apps from the same app

SHARE IT WITH YOUR TEAM
• Several people can work with the same agents in one sandbox
• Each conversation is shared or private

LET AN AGENT SEE YOUR PHONE, IF YOU WANT
This is off until you connect the phone. After that, you choose what an agent may use: a screen you agree to share, a folder you pick, your notifications. It cannot tap or type in other apps. A notification shows while it is connected, a Quick Settings tile pauses it, and a log on the phone lists every action.

WHAT YOU NEED
• An intentic account
• A sandbox, on your own computer or hosted by us
• Your own AI plan or API key. intentic does not include one

AI agents make mistakes. Check their work before you rely on it.

intentic is open source: https://github.com/intentic/intentic
```

### Graphics

| Asset | File |
| --- | --- |
| App icon, 512 × 512 | [store-icon-512.png](store-icon-512.png) |
| Feature graphic, 1024 × 500 | made 2026-12-23, not kept in the repository |
| Phone screenshots, 2 to 8 | made 2026-12-23 from the `bench` build's preview screens (README, Commands), at 1080 × 2160 and density 490 |

## App content

### Sign-in details for reviewers

Every feature sits behind a sign-in, and the ways in are Google and an emailed code. Reviewers need an account they can
open on their own, with a sandbox that is awake. **None exists yet.**

### Ads, news, health, government, finance

No ads. Not a news, health or government app. **Finance**: check the wallet extension before answering "none": agents
can pay from it, and its page can open in the app's web view.

### Target audience

18 and over. The app is not made for children.

### Content rating

Utility, productivity or communication app. No violence, sexual content, gambling or drugs. People can talk to each
other (a shared sandbox), and the app shows text written by AI models.

### Data safety

Play counts data as collected once it leaves the phone, so what goes to a person's own sandbox counts too: at its
intentic address the traffic passes through our relay, which decrypts it to route it.

| Question | Answer |
| --- | --- |
| Encrypted in transit | Yes |
| Accounts can be created in the app | Yes: OAuth, and an emailed code |
| Deletion | In the app and on the web: <https://app.intentic.dev/settings/data> |
| Shared with third parties | No. Processors work for us, and a model provider receives data under the person's own agreement |

| Data type | Why it leaves the phone | Optional |
| --- | --- | --- |
| Name, email address, user IDs | the account | No |
| Other in-app messages | conversations with agents and teammates, and a message a person reports to us | No |
| Photos, files and docs | what a person attaches, or a folder they let an agent use | Yes |
| Installed apps | the app list, once the phone is connected to an agent | Yes |
| Other user-generated content | a screen shared with an agent, other apps' notifications | Yes |
| App interactions, diagnostics | product analytics in the web screens (PostHog), off in Settings ▸ Data | Yes |
| Approximate location | PostHog may derive it from the network address | Yes |
| Device or other IDs | the Firebase token that delivers notifications | Yes |

Passwords filled or saved through autofill are sealed on the phone for the person's own computer. Nobody between them
can read them, and Play leaves end-to-end encrypted data out of this form.

### Foreground services

Play asks for each type's purpose and a link to a video of it in use. **No video exists yet.**

**Special use** (`ConnectionService`)

```
Keeps the phone connected to the user's own AI agent after the user pairs the two. The user starts it by pairing, or by choosing "Stay connected". A notification with a Pause button shows the whole time, and a Quick Settings tile also pauses it. In the default mode the connection closes after five minutes without a request. If the system deferred or stopped it, a request the user's agent is in the middle of would fail. No other foreground service type covers a connection to a user's own remote agent.
```

**Media projection** (`ProjectionService`)

```
Lets the user's own AI agent look at the screen when the user agrees to it. The agent asks, a notification says so, and Android's own screen sharing dialog asks the user to approve each session. The user can stop sharing at any time. The service must run while the screen is shared, because Android requires it for MediaProjection.
```

## Before production review

1. **A build with Report in it.** Play requires apps that show AI output to let people report it without leaving the
   app. A message's menu does since 2026-12-23, so bundles built before then (1.0.0, version code 2, included) lack it.
   The platform must be deployed first: a report is mailed to `ADMIN_EMAILS`, and refused where there are none.
2. **The web editor deployed.** Play requires its own billing for digital services. The app's web screens sell no hosted
   plan since 2026-12-23 (`nativeApp.ts`, `sellsPlans`), which reaches the app with the web's deploy, not with a build.
3. **Privacy policy.** It does not describe what the Android app can read (notifications, a shared screen, picked
   folders, the app list, sign-in forms) or that a reported message is mailed to us.
4. **Certificates.** Once Play holds its app-signing key, its SHA-256 goes into `ANDROID_APP_FINGERPRINTS` and into an
   Android OAuth client for Google sign-in (README, "Passkeys and App Links").

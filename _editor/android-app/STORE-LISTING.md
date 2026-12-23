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
| App or game | App. Created as a game by mistake on 2026-12-23: change it under Store settings, App category, before the forms below, since some of them ask a game other questions |
| Free or paid | Free (a free app can never become a paid one) |

## Store settings

- **App or game**: App
- **Category**: Productivity
- **Email address**: contact@intentic.dev (shown on the listing)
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

Every feature sits behind a sign-in, and the ways in are Google and an emailed code. Reviewers cannot read an inbox, so
one address has a code that never changes and is never mailed (`_platform/api/src/sign-in/review-code.ts`, 2026-12-23).

| Field | Value |
| --- | --- |
| Name | Review account |
| Username | `play-review@intentic.dev` |
| Password | the six digits in the secret `INTENTIC_PLATFORM__SIGN_IN_REVIEW_CODE` |

```
There is no password. On the sign-in screen enter the email address, tap "Email me a sign-in code", then type the six digits given as the password. The code is always the same and no email is sent. It can be asked for ten times an hour.
```

**Still to do**: the account has to be signed in to once, given a sandbox that is awake or wakes when opened, and an AI
model its agent can answer with. After the review, empty `SIGN_IN_REVIEW_EMAIL` and `SIGN_IN_REVIEW_CODE` to end it.

### Ads, news, health, government, finance

No ads. Not a news, health or government app.

**Finance**: "My app doesn't provide any financial features", as long as the hosted platform has no wallet. It has none:
`WALLET_CUSTODY_*` is unset in production (checked 2026-12-23). With one, the app approves an agent's USDC payments
natively (`mobile-core/src/client/wallet.rs`) and opens the wallet's page in its web view. That has to be declared as a
cryptocurrency wallet, and Play then asks for a licence per region (FinCEN in the US, MiCA authorisation in the EU, and
more: <https://support.google.com/googleplay/android-developer/answer/16329703>). So hide the wallet in the app, as
`sellsPlans` hides the plans, before turning it on in production.

### Trader status

Trader (the owner's answer, 2026-12-23: a Polish sole proprietorship, JDG). A trader's name, address, phone number and
email address are shown on the listing in the European Union, so they have to be the business's own.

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
3. **Privacy policy deployed.** Since 2026-12-23 it has a section on the Android app: what an agent can read on the
   phone, and that a reported message is mailed to us and kept at most 12 months. Google reads the live page.
4. **Certificates.** Play signs this app with three keys: one for Android 16 and older, and for Android 17 an RSA and a
   post-quantum (ML-DSA) one. One SHA-256, the one in Play's own asset links snippet, is in the infra repository's `ANDROID_APP_FINGERPRINTS` since 2026-12-23. The other
   two are missing there, so passkeys and App Links fail on the phones that check them. No Android OAuth client in the
   Google Cloud project names any of the three (checked 2026-12-23), so Google sign-in fails in every build installed
   from Play; an emailed code works.
5. **The release workflow's access.** Play Console, Users and permissions, lists nobody but the owner. The
   `play-publisher` service account behind `PLAY_SERVICE_ACCOUNT_JSON` has to be invited there with leave to release to
   testing tracks, or `mobile-release.yml` cannot upload.
6. **Twelve testers, or an organization account.** The account is a personal one, so Play opens production only after a
   closed test with at least 12 testers opted in for 14 days in a row
   (<https://support.google.com/googleplay/android-developer/answer/14151465>). Google's page asks that of personal
   accounts only, and tells anyone publishing for a business to use an organization account, which needs a D-U-N-S number
   (free, up to 30 days: <https://support.google.com/googleplay/android-developer/answer/13628312>). A personal account
   can be converted. Google does not say whether a converted one skips the test.

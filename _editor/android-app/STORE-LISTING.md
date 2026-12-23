# The Google Play listing, field by field

What Play Console asks for about `dev.intentic.app`, written out so submitting is copying. It describes the `play`
flavor only: the `direct` one is not on Google Play. Keep this file and the console in step.

The account is "intentic" (personal, id 7048067852242117419). `mobile-release.yml` uploads bundles; everything below is
entered by hand. All of it was entered and saved on 2026-12-23. Nothing has been sent for review yet: saved changes wait in
the console under Publishing overview.

## Create app

| Field | Value |
| --- | --- |
| App name | `intentic` |
| Package name | `dev.intentic.app` (permanent) |
| Default language | English (United States) |
| App or game | App |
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

The console asks which images were made or edited with AI and labels those in the store. The feature graphic is labelled:
the temple artwork behind it (`_site/site/src/assets/plate/temple-master.png`) came from an image model, which its
embedded content credentials say. The icon and the screenshots are not. A graphic without that artwork needs no label.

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
model its agent can answer with. The form has a required box saying these details open every feature, so do not send the
app for review before that is true. The switch that lets Google and its partners use the account for other testing is off.
After the review, empty `SIGN_IN_REVIEW_EMAIL` and `SIGN_IN_REVIEW_CODE` to end it.

### Ads, news, health, government, finance

No ads. Not a news, health or government app.

**Finance**: "My app doesn't provide any financial features", as long as the hosted platform has no wallet. It has none:
`WALLET_CUSTODY_*` is unset in production (checked 2026-12-23). With one, the app approves an agent's USDC payments
natively (`mobile-core/src/client/wallet.rs`) and opens the wallet's page in its web view. That has to be declared as a
cryptocurrency wallet, and Play then asks for a licence per region (FinCEN in the US, MiCA authorisation in the EU, and
more: <https://support.google.com/googleplay/android-developer/answer/16329703>). So hide the wallet in the app, as
`sellsPlans` hides the plans, before turning it on in production.

**Health**: no health features. **Advertising ID**: No. No build declares the `AD_ID` permission.

### Trader status and terms

Trader, taken over from the developer account (a Polish sole proprietorship, JDG). A trader's name, address, phone number
and email address are shown on the listing in the European Union. Terms of service: <https://intentic.dev/terms/>.

### Target audience

18 and over. The app is not made for children. The optional block on people Google takes for minors is off.

### Content rating

Category "All other app types". The result is Teen in the US, Parental guidance (PEGI) in Europe and 12 in Germany, the same
as ChatGPT, Claude and GitHub. The app itself holds none of what the questions name, but a model can write about it when
asked, so mentions in text are declared (the owner's choice, 2026-12-23).

| Question | Answer |
| --- | --- |
| Violence, strong language, drugs | Yes, in text only, never the app's main purpose. Language: mild and moderate. No slurs, no sexual expletives |
| Sexual content, nudity, gambling, age-restricted goods | No |
| People interact or share content | Yes. Only invited people, who can be removed; messages can be reported; chat is not moderated |
| Content from the internet | Yes |
| Exact location shared, digital purchases, cash or crypto rewards, a browser, news | No |

### Data safety

Play counts data as collected once it leaves the phone, so what goes to a person's own sandbox counts too: at its
intentic address the traffic passes through our relay, which decrypts it to route it.

| Question | Answer |
| --- | --- |
| Encrypted in transit | Yes |
| Accounts can be created in the app | Yes: OAuth, and an emailed code |
| Deletion link | <https://app.intentic.dev/settings/data> today. Change it to <https://intentic.dev/delete-account/> once that page is live: Google wants the steps and what is kept, readable without signing in |
| Shared with third parties | No. Processors work for us, and a model provider receives data under the person's own agreement |

| Data type | Why it leaves the phone | Optional |
| --- | --- | --- |
| Name, email address, user IDs | the account | No |
| Other in-app messages | conversations with agents and teammates, and a message a person reports to us | No |
| Photos, videos, files and docs | what a person attaches, or a folder they let an agent use | Yes |
| Installed apps | the app list, once the phone is connected to an agent | Yes |
| Other user-generated content | a screen shared with an agent, other apps' notifications | Yes |
| App interactions, crash logs, diagnostics | product analytics and error reports in the web screens (PostHog), off in Settings ▸ Data; the battery level, once the phone is connected to an agent | Yes |
| Approximate location | PostHog may derive it from the network address | Yes |
| Device or other IDs | the Firebase token that delivers notifications, registered whether or not notifications are allowed | No |

Dictation uses Android's own speech recognizer, so the app sends the words and never the sound. The form can be exported
and imported as CSV.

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
   app. Every message's menu does, an agent's or a person's, since 2026-12-23, so bundles built before then (1.0.0, version code 2, included) lack it.
   The platform must be deployed first: a report is mailed to `ADMIN_EMAILS`, and refused where there are none.
2. **The web editor deployed.** Play requires its own billing for digital services. The app's web screens sell no hosted
   plan since 2026-12-23 (`nativeApp.ts`, `sellsPlans`). `app.intentic.dev` moves only with a release (`ship-web.sh`), so
   this needs the first release after v1.468.0, not a new bundle.
3. **Privacy policy deployed.** Since 2026-12-23 it has a section on the Android app: what an agent can read on the
   phone, and that a reported message is mailed to us and kept at most 12 months. Google reads the live page, which has
   the section.
4. **Certificates.** Play signs this app with three keys: one for Android 16 and older, and for Android 17 an RSA and a
   post-quantum (ML-DSA) one. All three SHA-256 are in the infra repository's `ANDROID_APP_FINGERPRINTS`, and each key has
   an Android OAuth client in the Google Cloud project (2026-12-23). Passkeys and App Links work once the
   `intentic-platform` stacks are deployed with them.
5. **The deletion page deployed**, then its address put into the data safety form (above).
6. **Twelve testers, or an organization account.** The account is a personal one, so Play opens production only after a
   closed test with at least 12 testers opted in for 14 days in a row
   (<https://support.google.com/googleplay/android-developer/answer/14151465>). Google's page asks that of personal
   accounts only, and tells anyone publishing for a business to use an organization account, which needs a D-U-N-S number
   (free, up to 30 days: <https://support.google.com/googleplay/android-developer/answer/13628312>). A personal account
   can be converted. Google does not say whether a converted one skips the test.

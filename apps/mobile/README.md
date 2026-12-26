# Polso app

The iPhone app. It's built with Expo and runs on iOS only, because HealthKit is iOS only.

```sh
pnpm exec expo run:ios    # from apps/mobile on a Mac: build and install Polso Dev
pnpm dev:app              # then start the dev server it connects to
```

Without a Mac, build Polso Dev on EAS with `eas build --profile development` from this directory.

Expo generates the `ios/` project from the app configuration and native dependencies. Keep native
changes in the config or config plugins so a clean checkout can build them. The generated project
and bundle exports are ignored by Git.

## App identities

`POLSO_APP_VARIANT` picks the app identity. Each variant has its own bundle ID, so all three can be
installed on one phone, each with its own Health permissions.

Each variant is linked to its own EAS project: Polso Dev to `@webertim/polso-dev`, Polso Preview
to `@webertim/polso-preview` and the App Store app to `@webertim/polso`. A variant takes
over-the-air updates from its own project only.

| App           | iOS bundle ID          | `POLSO_APP_VARIANT`     |
| ------------- | ---------------------- | ----------------------- |
| Polso Dev     | `app.polso.dev`        | `development` (default) |
| Polso Preview | `app.polso.preview`    | `preview`               |
| Polso         | `app.polso.production` | `production`            |

If you distribute a fork, give it its own bundle IDs, name and icon, as described in the
[branding terms](../../TRADEMARKS.md).

## Preflight

Polso Dev loads its JavaScript from the dev server, so it only runs while that server is
reachable. Polso Preview runs on its own: the **Preflight** workflow ships every revision of
`main` that passed CI to its internal TestFlight group.

- When a TestFlight build exists for the revision's runtime version (the fingerprint of the
  native layer), the workflow publishes the JavaScript as an update on the `preflight` channel,
  and installed builds pick it up on their next launches.
- When the native layer changed, or the newest build is more than 80 days old (TestFlight builds
  expire after 90), it makes a new build on GitHub macOS runners and submits it to TestFlight
  (see Building and signing). Run the workflow by hand with **build** ticked to force a new build.
- Once Apple has processed a new build, the workflow's `record` job records it as a GitHub
  deployment to `polso-preflight`, with its runtime version and when Apple processed it, and later
  runs look builds up there. If that job fails, re-run it alone; without the record, the next push
  builds again. Builds recorded on EAS before 2026-12-18 still count.
- Apple may refuse to add a build to the group for some minutes after processing it, so the
  workflow asks again for up to 20 minutes. If it still fails there, the log says to add the build
  to the group by hand in App Store Connect; a new build isn't needed. A build that Apple rejects
  while processing it is not recorded. Run the workflow with **build** ticked for another one.
- Only the tip of `main` ships. If the newest commit fails CI, nothing ships until a later one
  passes. Runs wait for each other, so a build still ships when `main` moves while it is made, and
  the next run finds it. Re-running an old run's jobs ships nothing.

It runs only in `lightwork-studio/polso`, only for CI runs of pushes to `main`, and only while
`POLSO_PREFLIGHT_ENABLED` is `true` in the `polso-preflight` environment, which holds the
Expo token and the App Store Connect key. `scripts/preflight.sh` does the work, and
`scripts/preflight-config.mts` refuses to ship until the app is linked to its EAS project, its App
Store Connect record and a TestFlight group. To stop shipping, set the switch to `false`. To roll
back an update, revert its commit on `main`: preflight publishes the result as a new update. That
works when the reverted change was JavaScript only; a reverted native change gets a new build.

Polso Preview has its own bundle ID, so it asks for Health access again and pairs with your
server separately from Polso Dev.

### Building and signing

Preflight and App Store builds take two jobs, on separate runners, so that the native build never
runs next to a credential:

1. **build** gets no environment, no secret and a read-only GitHub token. `scripts/build-app.sh`
   generates `ios/`, runs `pod install` and compiles the app without signing it. CocoaPods, the pods
   and the prebuilt libraries they download aren't in the lockfile, so this is where a hijacked one
   would run. The app goes to the next job as the workflow artifact `unsigned-app`.
2. **publish** holds the credentials. It runs `eas build --local`, which gets the next build number
   and the signing certificate from EAS. Instead of building, that starts
   `scripts/eas-local-build.cjs`, which signs the app with `scripts/sign-app.cjs`. The job never
   runs CocoaPods or the native build, and it checks the app first: its bundle ID, version, update
   channel and runtime version must be this release's, and it may hold no links and no extensions.
   The entitlements come from the app config and the provisioning profile, not from the app.

The split protects the credentials, not the app: a hijacked pod would still be compiled into it.
An app extension needs a signature and a provisioning profile of its own, which `sign-app.cjs`
doesn't make yet.

### What the Expo token can do

Over-the-air updates aren't signed. EAS publishes
[signed updates](https://docs.expo.dev/eas-update/code-signing/) only on its Production and
Enterprise plans, and Polso uses the Free plan.

- **Whoever holds the Expo token can publish an update** to Polso Preview and to Polso, and so run
  their own JavaScript on every phone with the app, with its Health access and its pairing token.
  A token with that access covers every app in the Expo account. Releases get theirs from the GitHub
  environments `polso-preflight` and `app-store`. The approval that `app-store` asks for protects
  the workflow, not the token. The steps that hold it also run npm packages from the lockfile
  (eas-cli, the app config's plugins, Metro), which could copy it. The native build runs in a job
  without it.
- **Variables on EAS:** eas-cli hands the variables set on EAS (`eas env`) to the app config, the
  bundler and every command it starts, and the Expo token can add them. Polso sets none there:
  build settings live in `eas.json`. Every eas command in `scripts/preflight.sh` and
  `scripts/release-store.sh` loads `scripts/eas-no-server-env.cjs`, which makes eas-cli fail
  whenever EAS returns any, so a variable added with the token can't run code next to the App Store
  Connect key or change what gets built.
- **Provisioning profiles:** builds get theirs from EAS, where the Expo token can replace it, and a
  crafted one could change what the app may do and which certificate signs it.
  `scripts/eas-local-build.cjs` refuses every profile whose SHA-256 isn't in
  `certs/provisioning-profiles.json`. After renewing a profile (they last a year), commit the
  SHA-256 of the file Apple issued (`shasum -a 256 <file>`) there, not one read from EAS or from
  the log of a refused build.
- **Pods:** a native module may ask for a pod without an exact version. `pod install` would take the
  newest release of it from CocoaPods' public repository, so `plugins/pinned-pods.js` pins each to
  the commit of a release, and `scripts/check-pods.sh` stops a build with one that has no pin, or
  with a Swift package that a pod asks for. When a dependency update brings such a pod or needs a
  newer release, look through that release, then pin its commit: the `^{}` line of `git ls-remote
  <repository> '<tag>*'`, or the tag's own line if it has none. Changing a pin changes the runtime
  version, like any native change.

**If the token leaks:**

1. Set `POLSO_PREFLIGHT_ENABLED` and `POLSO_APP_STORE_ENABLED` to `false`, and revoke the token on
   expo.dev.
2. On expo.dev, look through both apps' projects: updates, branches, the branch each channel points
   to, environment variables and the stored signing credentials. Delete or restore what no workflow
   run accounts for.
3. Put a new token in both environments, turn the switches back on and publish a clean update. It
   reaches only its own runtime version. For any other that got a bad update, run the command for
   the app from this directory, and check that the link it prints is that app's project. Without
   `POLSO_APP_VARIANT` it changes Polso Dev instead.

   ```sh
   POLSO_APP_VARIANT=preview pnpm exec eas update:roll-back-to-embedded \
     --channel preflight --platform ios --runtime-version <version>
   POLSO_APP_VARIANT=production pnpm exec eas update:roll-back-to-embedded \
     --channel production --platform ios --runtime-version <version>
   ```

4. Tell people who may have run the update that their Health data may have been read. They should
   delete the app and install it again, because an update can point the app at another channel for
   good. The old tokens may have been copied, and the agents' one survives a reinstall. So they
   then revoke the phone on their server (`polso-server admin devices revoke`), pair it again, tap
   **New token…** in the Agents tab, and give their agents that one.

Builds of Polso Preview made between 13 and 16 December 2026 embed a code-signing certificate and
refuse unsigned updates. They need the next build from TestFlight.

## App Store

The **App Store** workflow releases Polso, the App Store app, from `main`. It runs only in
`lightwork-studio/polso`, and only while `POLSO_APP_STORE_ENABLED` is `true` in the `app-store`
environment, which holds the App Store Connect key and the Expo token, admits `main` alone, and
waits for the maintainer's approval on every run, with no admin bypass. A release asks for it after
the build, which needs no credentials.

- **A release** starts with a version tag such as `v1.0.0` on the final commit of a pull request
  merged into `main`, once CI has passed on it. The workflow checks both before any job gets a
  key, then builds that commit with the tag's version (see Building and signing). Once you approve
  the `publish` job, it signs the app, uploads it to App Store Connect, and records it as a GitHub
  deployment to `app-store`, with its runtime version.
  If the `record` job fails, re-run it alone: fixes for the release need it. The run's summary
  names the build number. Submit exactly that build for review in App Store Connect: preflight's
  key can upload builds for this app too, so any other build of that version didn't come from an
  approved run. Version tags can't be reused: pick a version higher than the last one App Store
  Connect has.
- **A fix** without native changes can ship as an over-the-air update instead of a new review.
  Once App Review has approved a release, set `POLSO_APPROVED_STORE_TAG` to its tag in the
  `app-store` environment. Then merge the fix, wait for CI, and run the workflow by hand with that
  tag and the fix's commit on `main`. It publishes the commit as an update on the
  `production` channel, but only if the approved release is the newest release tag on `main`
  (later releases with the same runtime would take the fix too), the fix has the approved
  release's runtime version (a fix that changes the native layer needs a new release), a store
  build with that runtime exists, and the live update for it is from an earlier commit (an old run
  never takes people back). Fixes must stay within what App Review approved. Older releases
  with the same runtime take the fix too. A later release tag blocks fixes until it is approved
  and named in `POLSO_APPROVED_STORE_TAG`.
- **Release tags are permanent:** a repository rule keeps them from being moved or deleted. If App
  Review rejects a release, tag the corrected commit with the next version. A tag with a version far
  too high blocks every fix and every lower release; removing it takes lifting that rule for a
  moment.
- **A native change on `main` ends fixes for the current release.** Fixes are commits of `main` with
  the release's runtime version, so after a native change not even a revert of a bad fix qualifies.
  Hold native changes back while a release may need fixes; otherwise revert the native change first
  or ship a new release.
- **If a fix is refused over the live update** because that one names no commit or an unknown one,
  look at it on EAS. Phones with the app run it, so act quickly. Delete it with
  `eas update:delete` and run the fix again.

`scripts/release-store.sh` does the work, and `scripts/release-config.mts` refuses to release
until the app is linked to an EAS project of its own and its App Store Connect record. To stop
releasing, set the switch to `false`. To roll back a fix, revert its commit on `main` and publish the
result as the next fix.

## App Store screenshots

Run the **Screenshots** workflow by hand on a branch. It builds Polso Dev as a screenshot build,
opens each screen on an iPhone simulator with a 6.9-inch display, sets it under its caption and
uploads the PNGs (1320 x 2868, in order) as the run's `app-store-screenshots` artifact, with the
bare captures in `raw/`. The captions and the order live in [`store/screenshots.json`](store/screenshots.json).
On a Mac, `scripts/screenshots.sh` does the same and writes `dist-screenshots/`.

A screenshot build shows made-up readings, a paired `homeserver.example.com` and agent access
switched on, in place of HealthKit, the Keychain and the network: it reads no Health data, sends
nothing and never listens. `POLSO_SCREENSHOTS=1` makes one, and only for Polso Dev:
`app.config.js` refuses it for Polso Preview and Polso, whose updates come only from their own EAS
projects, and a screenshot build takes no updates. The workflow needs no credentials.

## Health access

Polso asks to read every type in [`packages/mcp/src/health/catalog.ts`](../../packages/mcp/src/health/catalog.ts) that the phone's
iOS version has, and never asks to write. Blood pressure and food are read through their
component types (systolic and diastolic pressure, nutrients) rather than named in the request.
Medications, vision prescriptions and clinical records need their own authorization and aren't
requested yet. Background delivery is on only while Polso is paired with a server (see Your
server).

HealthKit doesn't tell apps which types a person declined, so the app can't tell "no access"
from "nothing recorded" and shows both as No data.

The quantity and category types come from the schema in `@kingstinct/react-native-healthkit`.
After upgrading that library, run `node scripts/health-types.mts` from this directory to refresh
`packages/mcp/src/health/types.generated.ts`; a test fails until you do.

## Agent access

The **Agents** screen switches on the MCP endpoint on the phone. It's off every time Polso
starts, and it serves only while Polso is open and in front. Control Center, Notification Center
and incoming calls don't count as leaving. The screen stays awake while it serves, because iOS
suspends apps soon after they leave the screen.

- **Address:** `http://<phone>:8765/mcp` on every network interface, IPv4 and IPv6, including
  cellular. On any network that gives the phone a public IPv6 address, cellular or Wi-Fi, the
  endpoint can be reachable from the internet while it serves; the token still guards it.
  Devices on the phone's Personal Hotspot can reach it too. The screen shows the Wi-Fi address.
  Over Tailscale, use the phone's Tailscale address.
- **Token:** every request needs `Authorization: Bearer <token>`. The token is 256 random bits,
  kept in the Keychain on this device only. It's readable only while the phone is unlocked, and
  a backup restores it only to the same phone. **New token** stops serving and deletes the old
  token at once, locking out every agent that had it. Copied tokens stay on the clipboard until
  something else is copied, and Universal Clipboard can pass them to your other Apple devices.
- **Web pages** can't send the token, and requests that carry an `Origin` header are refused even
  with it, so a site open in a browser can't reach the endpoint.
- **Limits:**
  - one request per connection, which closes after the answer;
  - the head must arrive within 5 seconds and the whole request within 15;
  - Health data must be read within 60 seconds, and the answer taken within 30;
  - at most 8 open connections, so anyone on the network can keep agents out for as long as they
    hold them, and a flood of connections can also slow the app down; leaving Polso stops it;
  - requests are answered one at a time. A Health read that times out can't be cancelled, so
    until it finishes, other requests get 503. If it never finishes, switch access off and on
    again.
- **Plain HTTP:** requests travel unencrypted, so anyone who can watch the network can see the
  token and the answers. Use agent access on your own Wi-Fi, or through Tailscale, which
  encrypts the traffic.

To turn it off, flip the switch, or leave Polso. Nothing listens while access is off.

The TCP server comes from `react-native-tcp-socket`, with a patch in `patches/` that stops a
connection reset at the wrong moment, or a flood of connections, from crashing the app.

## Your server

The **Server** screen pairs Polso with a [Polso server](../server/README.md) you run, which keeps
a copy of your Health data so agents can read it around the clock. The
[sync protocol](../../docs/sync-protocol.md) has the details.

- **Pairing:** open a link from `polso-server admin pair` on the iPhone, or copy it and tap
  **Paste pairing link**. Polso shows the server's name and pairs only when you confirm, and only
  with https servers: anyone can make a pairing link, so check it's your server. Pairing again
  replaces the earlier server.
- **What's sent:** every quantity and category record and every workout Polso can read, as the
  phone's own MCP endpoint reports them, plus HealthKit's daily statistics, your profile values
  and your time zone. Deletions in Health are passed on. The first sync sends your whole
  history, in batches of 1,000 records. Days are your time zone's: after it changes, Polso sends
  every type's daily statistics again, in the new zone's days.
- **When:** whenever Polso opens or comes to the front, and in the background while it's paired:
  HealthKit wakes Polso when a synced type gets new data, each type at most about hourly (with
  many types changing, wakes come more often), and Polso sends what changed in the roughly 25
  seconds iOS gives it. iOS decides when. It may wake Polso while the phone is locked; Health data can't
  be read then, so that wake does nothing, and the Health list waits until you open Polso. A sync
  that stops partway (no network, iOS ends the wake) resumes where it stopped: each type's
  position moves on only after the server accepted a batch. Unpairing switches the waking off,
  and so does starting Polso unpaired, in case an unpair was cut short.
- **Kept on the phone:** the server's address and this phone's token in the Keychain, readable
  after the phone's first unlock and never restored to another device. Each type's position is
  kept in a file in Polso's documents, and the list of types HealthKit watches in Polso's
  settings (restored with a backup; a Polso that starts unpaired clears it).
- **Send everything again** erases the server's copy and sends the whole history. **Unpair**
  forgets the server; **Erase its copy and unpair** asks the server to delete its copy first.
  If it can't, Polso keeps the pairing but pauses sending, also across launches, so it doesn't
  send everything to a server you asked to erase; try again, unpair without erasing, or tap
  **Sync now** to send again. A phone that loses its positions, after a reinstall say,
  erases the server's copy and sends everything again, since HealthKit can't tell it what was
  deleted meanwhile.

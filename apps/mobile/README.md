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

Polso Dev (`@webertim/polso-dev`) and Polso Preview (`@webertim/polso-preview`) are linked to
EAS projects. EAS builds of the App Store app stop at project linking until it gets a project of
its own. A linked variant takes over-the-air updates from its own project only.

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
  expire after 90), it builds the app on a GitHub macOS runner and submits it to TestFlight. Run
  the workflow by hand with **build** ticked to force a new build.
- Only the tip of `main` ships. If the newest commit fails CI, nothing ships until a later one
  passes.

It runs only in `lightwork-studio/polso`, only for CI runs of pushes to `main`, and only while
`POLSO_PREFLIGHT_ENABLED` is `true` in the `polso-preflight` environment, which holds the
Expo token, the App Store Connect key and the update signing key. `scripts/preflight.sh` does
the work, and `scripts/preflight-config.mts` refuses to ship until the app is linked to its EAS
project, its App Store Connect record and a TestFlight group. To stop shipping, set the switch to
`false`. To roll back an update, revert its commit on `main`: preflight publishes the result as a
new signed update. That works when the reverted change was JavaScript only; a reverted native
change gets a new build. `eas update:republish` signs the update again, so it works only with the
private key (`--private-key-path`).

Polso Preview has its own bundle ID, so it asks for Health access again and pairs with your
server separately from Polso Dev.

### Signed updates

Polso Preview, the only variant that takes over-the-air updates today, embeds the code-signing
certificate in [`certs/certificate.pem`](certs/certificate.pem) and runs only updates signed with
its private key ([expo-updates code signing](https://docs.expo.dev/eas-update/code-signing/)). An
update published to its channel without that key, even with the project's Expo token, is rejected
and the app keeps the update it has. Polso Dev is left out: a dev client runs whatever JavaScript
it is pointed at, so signing can't protect it, and its dev server would need the private key.

- **The key** is an RSA key pair. Its private key is the `EXPO_UPDATES_SIGNING_KEY_BASE64`
  secret (base64 of the PEM file, on one line) of the GitHub environment that publishes updates,
  today only `polso-preflight`. Only the workflow steps that run `scripts/preflight.sh` get it.
  The script takes it out of the environment, refuses to start when it is missing or doesn't
  match the certificate (`scripts/signing-key.mts`), and writes it to a file outside the project
  only while `eas update` runs with `--private-key-path`. It is never committed, and the
  infrastructure that manages the environments puts it there.
- **Variables on EAS:** eas-cli hands the variables set on EAS (`eas env`) to the app config, the
  bundler and every command it starts, and the Expo token can add them. Polso sets none there:
  build settings live in `eas.json`. Every eas command in `scripts/preflight.sh` loads
  `scripts/eas-no-server-env.cjs`, which makes eas-cli fail whenever EAS returns any, so a
  variable added with the token can't run code next to the key or change what gets signed.
- **What it doesn't cover:** the publish steps run the app's dependencies (eas-cli, Metro, the
  native build), which could copy the key. The lockfile pins most of them, but `eas build --local`
  downloads `eas-cli-local-build-plugin` at the version eas-cli names, with dependencies the
  lockfile doesn't pin. Someone with the Expo token can
  still serve an older update that preflight signed, and builds made before the certificate keep
  running unsigned updates.
- **Each variant chooses its certificate:** a linked variant that isn't the dev client must set
  `codeSigning` in `app.config.js` (`"app.json"` embeds the certificate there), or the config
  refuses to load. Polso, the App Store app, takes no updates yet. Before it does, it either
  embeds this certificate or gets its own with a key only its release environment holds; the
  certificate is built into the binary, so the choice comes before its first build.
- **The checks:** `scripts/preflight-config.mts` and a test refuse a variant that takes updates
  without a valid certificate. `scripts/signing-key.mts` runs the certificate check `eas update`
  runs, so a certificate it would refuse is never built into a binary, and `eas update` refuses to
  publish for a certificate without a key.
- **Builds made before the certificate** run unsigned updates for their own runtime version. The
  certificate changed that version, so the first preflight run with it makes a new build; testers
  should install it, and older builds can be expired in App Store Connect.
- **Rotating the key** needs a new certificate and key. Empty `certs/` and run
  `pnpm exec expo-updates codesigning:generate --key-output-directory keys
  --certificate-output-directory certs --certificate-validity-duration-years 10
  --certificate-common-name Polso` (`keys/` is ignored by git). Give the new certificate a new
  `keyid` in `app.json`, and put the new private key in each environment that publishes updates.
  The certificate's contents are part of the runtime version (`fingerprint.config.js`), so
  preflight builds again. Installed builds take only updates signed with the key they were built
  with. The certificate expires in December 2036.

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

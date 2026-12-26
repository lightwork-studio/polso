// Signs the app that scripts/build-app.sh built and packs it for upload. It runs in the publish jobs,
// next to the Expo token and the App Store Connect key, and the app comes from a job that ran code
// from outside the lockfile. So nothing in the app is run here, and it has to be exactly the kind of
// app expected: one bundle of plain files, without extensions, for this release.
"use strict";
const { execFileSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const { tmpdir } = require("node:os");
const { basename, join } = require("node:path");

const fromEas = createRequire(require.resolve("eas-cli/package.json", { paths: [__dirname] }));
const { parseBinaryPlistBuffer } = fromEas("./build/utils/plist");
const plist = fromEas("@expo/plist").default;

const readPlist = (path) => parseBinaryPlistBuffer(fs.readFileSync(path));
const sha1 = (data) => createHash("sha1").update(data).digest("hex").toUpperCase();

/** Runs a system tool without the job's credentials in its environment. */
function run(command, args, options = {}) {
  const { PATH, HOME, TMPDIR } = process.env;
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      ...options,
      env: { PATH, HOME, ...(TMPDIR && { TMPDIR }) },
    });
  } catch (error) {
    // Node's own message holds the whole command line, and so passwords, and the logs are public.
    throw new Error(`${command} ${args[0]} failed (${error.status ?? error.code}).`);
  }
}

/**
 * What the signature lets the app do: what the app config asks for, as far as the provisioning profile
 * allows it, and what Apple expects of every App Store build. Nothing comes from the built app.
 */
function entitlementsFor(requested, allowed, bundleId) {
  const appId = allowed["application-identifier"];
  if (typeof appId !== "string" || appId.replace(/^[^.]+\./, "") !== bundleId) {
    throw new Error(`The provisioning profile is for ${appId}, not ${bundleId}.`);
  }
  if (allowed["get-task-allow"] !== false || allowed["beta-reports-active"] !== true) {
    throw new Error("The provisioning profile isn't for App Store Connect.");
  }
  for (const [name, value] of Object.entries(requested)) {
    // Polso asks for switches only. Lists need a rule for what the profile's wildcards allow.
    if (value !== true || allowed[name] !== true) {
      throw new Error(`The provisioning profile doesn't allow ${name}: ${JSON.stringify(value)}.`);
    }
  }
  return {
    "application-identifier": appId,
    "com.apple.developer.team-identifier": allowed["com.apple.developer.team-identifier"],
    "beta-reports-active": true,
    "get-task-allow": false,
    ...requested,
  };
}

/** Refuses anything but plain files and folders: a link could pull a file of this job into the app. */
function plainFiles(folder) {
  const found = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push({ path, folder: true }, ...plainFiles(path));
    else if (entry.isFile() && fs.lstatSync(path).nlink === 1) found.push({ path, folder: false });
    else throw new Error(`The build holds a link or special file: ${path}`);
  }
  return found;
}

/** Checks the unpacked build and returns its app and the code inside it, innermost first. */
function checkedApp(folder, { bundleId, version, channel, runtime }) {
  const files = plainFiles(folder);
  const names = fs.readdirSync(folder).sort();
  const name = names.find((entry) => /^[A-Za-z0-9]+\.app$/.test(entry));
  if (!name || names.some((entry) => entry !== name && entry !== "Symbols")) {
    throw new Error(`The build should be one app and its Symbols, not: ${names.join(", ")}`);
  }
  const app = join(folder, name);
  // Each of these needs a signature and a provisioning profile of its own. Not by extname, which finds
  // none in a folder named just ".app".
  const extra = files.find(({ path }) => path !== app && /\.(app|appex|xpc)$/i.test(path));
  if (extra) throw new Error(`The build holds another program: ${extra.path}`);

  const info = readPlist(join(app, "Info.plist"));
  const updates = readPlist(join(app, "Expo.plist"));
  const read = (path) =>
    fs.existsSync(join(app, path)) ? fs.readFileSync(join(app, path), "utf8").trim() : undefined;
  for (const [what, got, expected] of [
    ["bundle ID", info.CFBundleIdentifier, bundleId],
    ["version", info.CFBundleShortVersionString, version],
    ["update channel", updates.EXUpdatesRequestHeaders?.["expo-channel-name"], channel],
    ["runtime version", read("EXUpdates.bundle/fingerprint"), runtime],
  ]) {
    if (!expected || got !== expected) {
      throw new Error(`The build's ${what} is ${got}, not ${expected}.`);
    }
  }
  const code = files
    .filter(({ path, folder }) => path.endsWith(folder ? ".framework" : ".dylib"))
    .map(({ path }) => path)
    .sort((a, b) => b.length - a.length);
  return { app, code };
}

/**
 * Signs the app in `archive` with the credentials eas-cli got from EAS, and writes it to `ipa`.
 * `expected` says which app it must be: bundleId, version, channel, runtime and entitlements.
 */
function signApp({ archive, ipa, credentials, buildNumber, expected }) {
  if (!/^[0-9]+(\.[0-9]+){0,2}$/.test(buildNumber ?? "")) {
    throw new Error(`Not a build number: ${buildNumber}`);
  }
  const work = fs.mkdtempSync(join(tmpdir(), "polso-sign-"));
  const keychain = join(work, "sign.keychain-db");
  let searched;
  try {
    const payload = join(work, "ipa", "Payload");
    const unpacked = join(work, "unpacked");
    fs.mkdirSync(payload, { recursive: true });
    fs.mkdirSync(unpacked);
    // Neither tar follows a link out of the folder; the links themselves are refused below.
    run("tar", ["-xf", archive, "-C", unpacked]);
    const { app: built } = checkedApp(unpacked, expected);
    const symbols = join(unpacked, "Symbols");
    if (!fs.existsSync(symbols) || fs.readdirSync(symbols).length === 0) {
      throw new Error("The build has no crash symbols.");
    }
    fs.renameSync(symbols, join(work, "ipa", "Symbols"));
    fs.renameSync(built, join(payload, basename(built)));
    // Checked again as iOS reads them: of a key given twice, Apple's parser may take the other one.
    for (const name of ["Info.plist", "Expo.plist"]) {
      run("plutil", ["-convert", "binary1", join(payload, basename(built), name)]);
    }
    const { app, code } = checkedApp(payload, expected);

    const profile = join(app, "embedded.mobileprovision");
    fs.writeFileSync(profile, Buffer.from(credentials.provisioningProfileBase64, "base64"));
    const profileInfo = plist.parse(run("security", ["cms", "-D", "-i", profile]));
    const entitlements = join(work, "entitlements.plist");
    const granted = entitlementsFor(
      expected.entitlements,
      profileInfo.Entitlements,
      expected.bundleId,
    );
    fs.writeFileSync(entitlements, plist.build(granted));

    const password = randomUUID();
    const certificate = join(work, "certificate.p12");
    const { dataBase64, password: certificatePassword } = credentials.distributionCertificate;
    fs.writeFileSync(certificate, Buffer.from(dataBase64, "base64"), { mode: 0o600 });
    run("security", ["create-keychain", "-p", password, keychain]);
    run("security", ["set-keychain-settings", keychain]);
    run("security", ["unlock-keychain", "-p", password, keychain]);
    const importing = ["import", certificate, "-k", keychain, "-f", "pkcs12"];
    run("security", [...importing, "-P", certificatePassword ?? "", "-T", "/usr/bin/codesign"]);
    // Lets codesign use the key without a dialog.
    const partitions = ["-S", "apple-tool:,apple:", "-s", "-k", password];
    run("security", ["set-key-partition-list", ...partitions, keychain]);
    // codesign builds the certificate chain only from keychains in the search list.
    const search = ["list-keychains", "-d", "user"];
    searched = [...run("security", search).matchAll(/"(.+)"/g)].map(([, path]) => path);
    run("security", [...search, "-s", keychain, ...searched]);

    // The certificate the profile names, by its hash.
    const named = profileInfo.DeveloperCertificates.map((data) =>
      sha1(Buffer.from(data, "base64")),
    );
    const identity = [
      ...run("security", ["find-identity", keychain]).matchAll(/\b[0-9A-F]{40}\b/g),
    ].find(([hash]) => named.includes(hash))?.[0];
    if (!identity) throw new Error("The provisioning profile names another signing certificate.");

    run("plutil", ["-replace", "CFBundleVersion", "-string", buildNumber, join(app, "Info.plist")]);
    const sign = ["--force", "--sign", identity, "--keychain", keychain, "--timestamp=none"];
    for (const path of code) run("codesign", [...sign, path]);
    run("codesign", [...sign, "--generate-entitlement-der", "--entitlements", entitlements, app]);
    // Also that the certificate chains to Apple, which App Store Connect would refuse only later.
    run("codesign", ["--verify", "--deep", "--strict", "-R=anchor apple generic", app]);

    fs.rmSync(ipa, { force: true });
    run("zip", ["-qry", ipa, "."], { cwd: join(work, "ipa") });
    console.log(
      `Signed ${basename(app)} ${expected.version} (${buildNumber}) with ${Object.keys(granted).join(", ")}`,
    );
  } finally {
    if (searched) run("security", ["list-keychains", "-d", "user", "-s", ...searched]);
    if (fs.existsSync(keychain)) run("security", ["delete-keychain", keychain]);
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { entitlementsFor, signApp };

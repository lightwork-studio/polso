// Checks the unpacked files scripts/upload-sentry.sh is about to upload. A build's come from the
// native build job, which ran code from outside the lockfile, and an update's from a release job;
// both are uploaded by the Sentry workflow, which holds the Sentry token. So, as scripts/sign-app.cjs
// does for the app, only plain files and folders may be there, with no links that could point the
// upload at a file of the job, and no more of them than a real build has. A build's files are
// exactly main.jsbundle, main.jsbundle.map and a dSYMs folder.
//
//   node check-sentry-files.cjs <build|update> <folder>
"use strict";
const fs = require("node:fs");
const { join, relative, sep } = require("node:path");

/** Polso's dSYMs and maps take a few hundred MB in a few hundred files; this leaves room. */
const MAX_BYTES = 2 * 1024 ** 3;
const MAX_FILES = 20_000;
const BUILD_TOP = new Map([
  ["main.jsbundle", "file"],
  ["main.jsbundle.map", "file"],
  ["dSYMs", "folder"],
]);

/** Throws unless `folder` holds only what a build's (or an update's) Sentry files may hold. */
function checkSentryFiles(folder, kind = "build", limits = { bytes: MAX_BYTES, files: MAX_FILES }) {
  let bytes = 0;
  let files = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = relative(folder, path).split(sep).join("/");
      const stat = fs.lstatSync(path);
      const type = stat.isDirectory() ? "folder" : stat.isFile() && stat.nlink === 1 ? "file" : "";
      if (!type) throw new Error(`The Sentry files hold a link or special file: ${name}`);
      if (kind === "build" && dir === folder && BUILD_TOP.get(entry.name) !== type) {
        throw new Error(`The Sentry files hold something unexpected: ${name}`);
      }
      files += 1;
      bytes += type === "file" ? stat.size : 0;
      if (files > limits.files)
        throw new Error(`The Sentry files hold over ${limits.files} entries.`);
      if (bytes > limits.bytes) throw new Error(`The Sentry files are over ${limits.bytes} bytes.`);
      if (type === "folder") walk(path);
    }
  };
  walk(folder);
}

module.exports = { checkSentryFiles, MAX_BYTES, MAX_FILES };

if (require.main === module) {
  const [kind, folder] = process.argv.slice(2);
  try {
    if (kind !== "build" && kind !== "update")
      throw new Error(`Expected build or update, not ${kind}.`);
    checkSentryFiles(folder, kind);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

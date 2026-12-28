// Checks the unpacked Sentry files of a build before scripts/upload-sentry.sh uploads them. They come
// from the native build job, which ran code from outside the lockfile, and are uploaded in a job that
// holds the Sentry token. So, as scripts/sign-app.cjs does for the app, only the expected kind of
// files may be there: main.jsbundle, main.jsbundle.map and a dSYMs folder, as plain files and
// folders, with no links that could point the upload at a file of this job.
//
//   node check-sentry-files.cjs <folder>
"use strict";
const fs = require("node:fs");
const { join, relative, sep } = require("node:path");

const TOP = new Map([
  ["main.jsbundle", "file"],
  ["main.jsbundle.map", "file"],
  ["dSYMs", "folder"],
]);

/** Throws unless `folder` holds only what a build's Sentry files may hold. */
function checkSentryFiles(folder) {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = relative(folder, path).split(sep).join("/");
      const stat = fs.lstatSync(path);
      const kind = stat.isDirectory() ? "folder" : stat.isFile() && stat.nlink === 1 ? "file" : "";
      if (!kind) throw new Error(`The Sentry files hold a link or special file: ${name}`);
      if (dir === folder && TOP.get(entry.name) !== kind) {
        throw new Error(`The Sentry files hold something unexpected: ${name}`);
      }
      if (kind === "folder") walk(path);
    }
  };
  walk(folder);
}

module.exports = { checkSentryFiles };

if (require.main === module) {
  try {
    checkSentryFiles(process.argv[2]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

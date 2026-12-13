// The runtime fingerprint hashes the app config, which names the code-signing certificate but not
// its contents. A new certificate under the same path and keyid must still make a new runtime, or
// preflight would publish updates signed with the new key to builds that only accept the old one.
// The certificate is the one the variant being fingerprinted embeds; the dev client embeds none.
const { posix } = require("node:path");
const resolveApp = require("./app.config.js");

const certificate = resolveApp({ config: require("./app.json").expo }).updates
  ?.codeSigningCertificate;

/** @type {import('expo/fingerprint').Config} */
module.exports = {
  extraSources: certificate
    ? [
        {
          type: "file",
          filePath: posix.normalize(certificate),
          reasons: ["updatesCodeSigningCertificate"],
        },
      ]
    : [],
};

// Expo's Metro config, with Sentry's serializer: it gives each bundle and its source map a debug
// ID, so Sentry can match a crash in a release build to the right source map.
const { getSentryExpoConfig } = require("@sentry/react-native/metro");

module.exports = getSentryExpoConfig(__dirname);

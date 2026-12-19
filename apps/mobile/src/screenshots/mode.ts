import Constants from "expo-constants";
import { isScreenshotBuild } from "./gate";

/** True only in a screenshot build of Polso Dev: see gate.ts and app.config.js. */
export const screenshotMode = isScreenshotBuild(Constants.expoConfig);

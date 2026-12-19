import { screenshotMode } from "../screenshots/mode";
import { sampleHealth } from "../screenshots/sample";
import { healthKit } from "./healthkit";
import type { HealthSource } from "./reader";

/** Where the screens read Health: HealthKit, or made-up readings in a screenshot build. */
export const healthSource: HealthSource = screenshotMode ? sampleHealth : healthKit;

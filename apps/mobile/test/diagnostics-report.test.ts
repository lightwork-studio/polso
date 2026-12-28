import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  draftProblem,
  MAX_SCREENSHOT_BYTES,
  mailtoLink,
  toFeedback,
} from "../src/diagnostics/report";

// The start of a JPEG, as the photo picker hands over every picture, PNG and HEIC photos too.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString(
  "base64",
);

describe("a problem report", () => {
  it("sends only what the person wrote, their email and the screenshot they picked", () => {
    const feedback = toFeedback({
      message: "  Sync stops after a minute  ",
      email: " tim@example.com ",
      screenshot: { base64: JPEG },
    });
    expect(feedback.message).toBe("Sync stops after a minute");
    expect(feedback.email).toBe("tim@example.com");
    expect(feedback.attachments).toHaveLength(1);
    const [attachment] = feedback.attachments;
    expect(attachment?.filename).toBe("screenshot.jpg");
    expect(attachment?.contentType).toBe("image/jpeg");
    // The JPEG signature: the bytes are the picked image, decoded.
    expect([...(attachment?.data.slice(0, 3) ?? [])]).toEqual([0xff, 0xd8, 0xff]);
  });

  it("leaves the email out when there is none, and attaches nothing unless picked", () => {
    const feedback = toFeedback({ message: "Crashes on launch", email: "" });
    expect(feedback).toEqual({ message: "Crashes on launch", attachments: [] });
  });

  it("refuses an empty report, a bad email and an oversized screenshot", () => {
    expect(draftProblem({ message: "   ", email: "" })).toBe("empty");
    expect(draftProblem({ message: "x", email: "not an email" })).toBe("badEmail");
    const big = Buffer.alloc(MAX_SCREENSHOT_BYTES + 1).toString("base64");
    expect(draftProblem({ message: "x", email: "", screenshot: { base64: big } })).toBe(
      "screenshotTooBig",
    );
    expect(() => toFeedback({ message: "", email: "" })).toThrow();
  });

  it("falls back to an email with the message when the build can't send reports", () => {
    const link = mailtoLink("Sync stops & restarts");
    expect(link.startsWith("mailto:support@timweb.app?")).toBe(true);
    const query = new URLSearchParams(link.split("?")[1]);
    expect(query.get("body")).toBe("Sync stops & restarts");
    expect(link).not.toContain("+");
  });
});

describe("the app's crash report setting", () => {
  const require = createRequire(import.meta.url);
  const resolve = require("../app.config.js");
  const { expo: base } = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
  const dsn = "https://key@o1.ingest.de.sentry.io/1";

  afterEach(() => {
    resolve.sentry.dsn = "";
    vi.unstubAllEnvs();
  });

  it("carries no DSN when none is set, so the app sends nothing", () => {
    vi.stubEnv("POLSO_APP_VARIANT", "production");
    expect(resolve({ config: base }).extra?.sentryDsn).toBeUndefined();
  });

  it("gives each variant the DSN and its name, but never a screenshot build", () => {
    resolve.sentry.dsn = dsn;
    for (const variant of ["development", "preview", "production"]) {
      vi.stubEnv("POLSO_APP_VARIANT", variant);
      expect(resolve({ config: base }).extra).toMatchObject({
        sentryDsn: dsn,
        polsoVariant: variant,
      });
    }
    vi.stubEnv("POLSO_APP_VARIANT", "development");
    vi.stubEnv("POLSO_SCREENSHOTS", "1");
    expect(resolve({ config: base }).extra?.sentryDsn).toBeUndefined();
  });
});

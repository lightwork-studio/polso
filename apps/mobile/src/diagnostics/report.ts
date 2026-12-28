// "Report a problem": what the person writes, an optional email to answer to, and an optional
// screenshot they pick. Nothing else of theirs goes with it; ./scrub takes out what the SDK adds.
import { Buffer } from "buffer";

export const SUPPORT_EMAIL = "support@timweb.app";
/** The longest report Sentry keeps whole. */
export const MAX_MESSAGE = 4000;
/** Screenshots above this would use up the free plan's attachment space quickly. */
export const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;

export interface Screenshot {
  /** Base64, as the photo picker returns it. */
  readonly base64: string;
  readonly mimeType?: string;
}

export interface ReportDraft {
  readonly message: string;
  readonly email: string;
  readonly screenshot?: Screenshot;
}

export interface FeedbackAttachment {
  readonly filename: string;
  readonly data: Uint8Array;
  readonly contentType: string;
}

export interface Feedback {
  readonly message: string;
  readonly email?: string;
  readonly attachments: readonly FeedbackAttachment[];
}

export type DraftProblem = "empty" | "tooLong" | "badEmail" | "screenshotTooBig";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** What stops the draft from being sent, if anything. */
export function draftProblem(draft: ReportDraft): DraftProblem | undefined {
  const message = draft.message.trim();
  if (!message) return "empty";
  if (message.length > MAX_MESSAGE) return "tooLong";
  const email = draft.email.trim();
  if (email && !EMAIL.test(email)) return "badEmail";
  if (
    draft.screenshot &&
    Buffer.byteLength(draft.screenshot.base64, "base64") > MAX_SCREENSHOT_BYTES
  )
    return "screenshotTooBig";
  return undefined;
}

export const problemText: Record<DraftProblem, string> = {
  empty: "Describe the problem first.",
  tooLong: `Keep it under ${MAX_MESSAGE.toLocaleString("en-US")} characters.`,
  badEmail: "That email address doesn't look right. Fix it, or leave it empty.",
  screenshotTooBig: "That screenshot is too large. Pick a smaller one.",
};

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/heic": "heic",
};

/** The report as Sentry's captureFeedback takes it. Throws if the draft can't be sent. */
export function toFeedback(draft: ReportDraft): Feedback {
  const problem = draftProblem(draft);
  if (problem) throw new Error(problemText[problem]);
  const email = draft.email.trim();
  const attachments: FeedbackAttachment[] = [];
  if (draft.screenshot) {
    const contentType = draft.screenshot.mimeType ?? "image/jpeg";
    attachments.push({
      filename: `screenshot.${EXTENSIONS[contentType] ?? "jpg"}`,
      data: new Uint8Array(Buffer.from(draft.screenshot.base64, "base64")),
      contentType,
    });
  }
  return { message: draft.message.trim(), ...(email && { email }), attachments };
}

/** The email Polso opens when it can't send reports itself, as in a fork without a DSN. */
export function mailtoLink(message: string): string {
  const query = new URLSearchParams({ subject: "Problem with Polso", body: message.trim() });
  // URLSearchParams writes spaces as "+", which mail apps show as they are.
  return `mailto:${SUPPORT_EMAIL}?${query.toString().replace(/\+/g, "%20")}`;
}

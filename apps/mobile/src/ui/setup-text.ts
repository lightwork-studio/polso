import { claudeCodeCommand, jsonConfig } from "../mcp/setup";

/** The token as the setup sheet shows it: its first six and last four characters. */
export const shortToken = (token: string) => `${token.slice(0, 6)}…${token.slice(-4)}`;

/**
 * The text to paste into an agent's setup: `copy` holds the whole token, `shown` only a
 * shortened one, built from the shortened token rather than by searching the copy for it.
 */
export function setupText(kind: "claude" | "json", url: string, token: string) {
  const build = kind === "claude" ? claudeCodeCommand : jsonConfig;
  return { copy: build(url, token), shown: build(url, shortToken(token)) };
}

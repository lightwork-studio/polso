// Adds a build that scripts/preflight.sh uploaded to Polso Preview's TestFlight group. `eas submit`
// can do it too, but it asks once, and Apple may answer that it knows no such build for minutes
// after it calls the build processed. This asks again until Apple has it.
// Run: `node scripts/testflight-group.mts <PolsoPreview.ipa> <runtime version>`, with ASC_KEY_PATH,
// ASC_KEY_ID and ASC_ISSUER_ID naming an App Store Connect API key.
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { committedConfig } from "./preflight-config.mts";
import { storeBuildNumber } from "./store-build-info.mts";

const API = "https://api.appstoreconnect.apple.com";
const WAIT_MS = 30_000;
const GIVE_UP_AFTER_MS = 20 * 60_000;

export interface Upload {
  appId: string;
  group: string;
  version: string;
  build: string;
}

interface Answer {
  status: number;
  body: {
    data?: { id: string; attributes?: { name?: string; processingState?: string } }[];
    errors?: { title?: string; detail?: string }[];
  };
}
/** Sends one request to App Store Connect. Rejects when no answer comes. */
export type Request = (method: "GET" | "POST", path: string, body?: unknown) => Promise<Answer>;

interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}
const clock: Clock = {
  now: Date.now,
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  log: console.log,
};

/** Requests signed with an App Store Connect API key, each with a fresh token. */
export function appStoreConnect(keyPem: string, keyId: string, issuerId: string): Request {
  const key = createPrivateKey(keyPem);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return async (method, path, body) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: issuerId, iat: now - 30, exp: now + 300, aud: "appstoreconnect-v1" };
    const unsigned = `${encode({ alg: "ES256", kid: keyId, typ: "JWT" })}.${encode(claims)}`;
    const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${unsigned}.${signature.toString("base64url")}`,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    // A success without content, or an error page from a proxy, isn't JSON.
    const parsed = text.startsWith("{") ? JSON.parse(text) : {};
    return { status: response.status, body: parsed };
  };
}

const describe = ({ status, body }: Answer) =>
  [`HTTP ${status}`, body.errors?.[0]?.detail ?? body.errors?.[0]?.title]
    .filter(Boolean)
    .join(": ");
const passing = (status: number) => status === 429 || status >= 500;

/**
 * Adds the build to the group, asking again while Apple doesn't have it yet, is busy or can't be
 * reached. Throws at once on any other answer, and when it has asked for 20 minutes.
 */
export async function addToGroup(
  { appId, group, version, build }: Upload,
  request: Request,
  { now, sleep, log }: Clock = clock,
): Promise<void> {
  const deadline = now() + GIVE_UP_AFTER_MS;
  const query = (values: Record<string, string>) => new URLSearchParams(values).toString();

  /** One try: undefined when the build is in the group, or why it isn't yet. */
  const attempt = async (): Promise<string | undefined> => {
    const ask = async (...args: Parameters<Request>): Promise<Answer | string> => {
      try {
        const answer = await request(...args);
        return passing(answer.status) ? describe(answer) : answer;
      } catch (error) {
        return (error as Error).message;
      }
    };
    const groups = await ask(
      "GET",
      `/v1/betaGroups?${query({ "filter[app]": appId, "filter[name]": group, limit: "200" })}`,
    );
    if (typeof groups === "string") return groups;
    if (groups.status !== 200) throw new Error(`Can't read the groups: ${describe(groups)}`);
    const groupId = groups.body.data?.find((found) => found.attributes?.name === group)?.id;
    if (!groupId) throw new Error(`The app has no TestFlight group named ${group}.`);

    const builds = await ask(
      "GET",
      `/v1/builds?${query({
        "filter[app]": appId,
        "filter[version]": build,
        "filter[preReleaseVersion.version]": version,
      })}`,
    );
    if (typeof builds === "string") return builds;
    if (builds.status !== 200) throw new Error(`Can't read the builds: ${describe(builds)}`);
    const found = builds.body.data?.[0];
    if (!found) return "Apple doesn't list the build yet";
    const state = found.attributes?.processingState;
    if (state === "PROCESSING") return "Apple is still processing the build";
    if (state !== "VALID") throw new Error(`Apple's processing of the build ended as ${state}.`);

    const added = await ask("POST", `/v1/builds/${found.id}/relationships/betaGroups`, {
      data: [{ type: "betaGroups", id: groupId }],
    });
    if (typeof added === "string") return added;
    // "There is no resource of type 'builds'", although Apple just listed it (#28).
    if (added.status === 404) return describe(added);
    if (added.status !== 204) throw new Error(`Apple refused the build: ${describe(added)}`);
    return undefined;
  };

  for (;;) {
    const waiting = await attempt();
    if (waiting === undefined) return;
    if (now() + WAIT_MS > deadline) throw new Error(`Gave up after 20 minutes: ${waiting}`);
    log(`${waiting}. Asking again in ${WAIT_MS / 1000} seconds.`);
    await sleep(WAIT_MS);
  }
}

// Compared through realpath, as in preflight-config.mts, so the step never skips itself.
if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  const [ipa = "", runtime = ""] = process.argv.slice(2);
  const { ASC_KEY_PATH = "", ASC_KEY_ID = "", ASC_ISSUER_ID = "" } = process.env;
  const { app, eas } = committedConfig("preview");
  const { ascAppId: appId = "", groups = [] } = eas.submit?.preview?.ios ?? {};
  const version = app.version ?? "";
  let build = "";
  try {
    build = await storeBuildNumber(ipa, version, runtime, app.ios?.bundleIdentifier);
    const request = appStoreConnect(readFileSync(ASC_KEY_PATH, "utf8"), ASC_KEY_ID, ASC_ISSUER_ID);
    for (const group of groups) {
      await addToGroup({ appId, group, version, build }, request);
      console.log(`Added ${version} (${build}) to the TestFlight group ${group}.`);
    }
  } catch (error) {
    console.error((error as Error).message);
    console.error(
      `TestFlight has ${version} (${build || "unknown build"}), but testers don't get it until it is added to ${groups.join(", ")}: https://appstoreconnect.apple.com/apps/${appId}/testflight/ios`,
    );
    process.exit(1);
  }
}

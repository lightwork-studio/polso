import { generateKeyPairSync, verify } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import {
  addToGroup,
  appStoreConnect,
  processedBuild,
  type Request,
} from "../scripts/testflight-group.mts";

const UPLOAD = { appId: "6843500117", version: "0.1.0", build: "5" };
const MINUTE = 60_000;
type Answer = Awaited<ReturnType<Request>>;

const ok = (data: Answer["body"]["data"]): Answer => ({ status: 200, body: { data } });
const refused = (status: number, detail: string): Answer => ({
  status,
  body: { errors: [{ detail }] },
});
const unknownBuild = refused(404, "There is no resource of type 'builds' with id 'build-5'");

/**
 * An App Store Connect that gives its answers for builds and additions in turn, and then keeps to
 * the last, with a clock that only sleeping moves.
 */
function apple({
  groups = ok([
    { id: "group-2", attributes: { name: "Preflight 2" } },
    { id: "group-1", attributes: { name: "Preflight" } },
  ]),
  builds = [ok([{ id: "build-5", attributes: { processingState: "VALID" } }])],
  added = [{ status: 204, body: {} }],
}: {
  groups?: Answer;
  builds?: (Answer | Error)[];
  added?: (Answer | Error)[];
} = {}) {
  let time = 0;
  const posts: { path: string; body: unknown }[] = [];
  const lookups: Record<string, Record<string, string>> = {};
  const next = (answers: (Answer | Error)[]) => {
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (!answer || answer instanceof Error) throw answer;
    return answer;
  };
  const request: Request = async (method, path, body) => {
    if (method === "POST") {
      posts.push({ path, body });
      return next(added);
    }
    const url = new URL(path, "https://apple.invalid");
    lookups[url.pathname] = Object.fromEntries(url.searchParams);
    return url.pathname === "/v1/betaGroups" ? groups : next(builds);
  };
  const clock = {
    now: () => time,
    sleep: async (ms: number) => {
      time += ms;
    },
    log: () => {},
  };
  const run = async () => {
    const buildId = await processedBuild(UPLOAD, request, clock);
    await addToGroup({ appId: UPLOAD.appId, buildId, group: "Preflight" }, request, clock);
  };
  return { posts, lookups, waited: () => time, run };
}

it("keeps asking until Apple's groups know the build it just processed", async () => {
  const processing = ok([{ id: "build-5", attributes: { processingState: "PROCESSING" } }]);
  const valid = ok([{ id: "build-5", attributes: { processingState: "VALID" } }]);
  const store = apple({
    builds: [ok([]), processing, new Error("fetch failed"), valid],
    added: [unknownBuild, refused(503, "Busy"), unknownBuild, { status: 204, body: {} }],
  });
  await store.run();
  expect(store.posts).toHaveLength(4);
  expect(store.posts.at(-1)).toEqual({
    path: "/v1/builds/build-5/relationships/betaGroups",
    body: { data: [{ type: "betaGroups", id: "group-1" }] },
  });
  // Only this app's group, and this one build, never another version's with the same number.
  expect(store.lookups).toEqual({
    "/v1/builds": {
      "filter[app]": "6843500117",
      "filter[version]": "5",
      "filter[preReleaseVersion.version]": "0.1.0,0.1",
    },
    "/v1/betaGroups": {
      "filter[app]": "6843500117",
      "filter[name]": "Preflight",
      limit: "200",
    },
  });
});

it("gives the group 20 minutes of its own after Apple processed the build", async () => {
  const processing = ok([{ id: "build-5", attributes: { processingState: "PROCESSING" } }]);
  const valid = ok([{ id: "build-5", attributes: { processingState: "VALID" } }]);
  const store = apple({
    builds: [...Array(16).fill(processing), valid],
    added: [unknownBuild],
  });
  await expect(store.run()).rejects.toThrow(
    "Gave up after 20 minutes: HTTP 404: There is no resource of type 'builds'",
  );
  expect(store.waited()).toBe(28 * MINUTE);

  const stuck = apple({ builds: [processing] });
  await expect(stuck.run()).rejects.toThrow("20 minutes: Apple is still processing the build");
  expect(stuck.posts).toEqual([]);
});

it("fails at once when asking again can't help", async () => {
  const failed = ok([{ id: "build-5", attributes: { processingState: "INVALID" } }]);
  for (const [answers, message] of [
    [{ groups: refused(401, "Not authorized") }, "Can't read the groups: HTTP 401: Not authorized"],
    [{ groups: ok([{ id: "g", attributes: { name: "Other" } }]) }, "no TestFlight group named"],
    [{ builds: [refused(403, "Forbidden")] }, "Can't read the builds: HTTP 403: Forbidden"],
    [{ builds: [failed] }, "processing of the build ended as INVALID"],
    [{ added: [refused(409, "Not allowed")] }, "Apple refused the build: HTTP 409: Not allowed"],
  ] as const) {
    const store = apple(answers as Parameters<typeof apple>[0]);
    await expect(store.run()).rejects.toThrow(message);
    expect(store.waited(), message).toBe(0);
  }
});

afterEach(() => vi.unstubAllGlobals());

it("signs each request with the App Store Connect key", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response(null));
  vi.stubGlobal("fetch", fetched);
  await appStoreConnect(pem, "KEYID", "issuer")("POST", "/v1/builds", { data: [] });

  const [url, init] = fetched.mock.calls[0] ?? [];
  expect(url).toBe("https://api.appstoreconnect.apple.com/v1/builds");
  expect(init?.body).toBe('{"data":[]}');
  const [, token = ""] = new Headers(init?.headers).get("authorization")?.split(" ") ?? [];
  const [header = "", claims = "", signature = ""] = token.split(".");
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
  expect(read(header)).toEqual({ alg: "ES256", kid: "KEYID", typ: "JWT" });
  const { iss, aud, iat, exp } = read(claims);
  expect({ iss, aud }).toEqual({ iss: "issuer", aud: "appstoreconnect-v1" });
  // Apple refuses tokens that last more than 20 minutes.
  expect(exp - iat).toBeLessThan(20 * 60);
  const key = { key: publicKey, dsaEncoding: "ieee-p1363" } as const;
  const signed = Buffer.from(`${header}.${claims}`);
  expect(verify("sha256", signed, key, Buffer.from(signature, "base64url"))).toBe(true);
});

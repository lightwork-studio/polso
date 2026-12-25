// Checks a Podfile.lock from `pod install` for native code the install chose itself: no pod may come
// from a spec repo (CocoaPods' public trunk), every pod from git must name its commit, and none may
// be downloaded from a URL. Pods a native module needs from outside node_modules are pinned by
// commit in plugins/pinned-pods.js. Release builds run `pod install` next to the Expo token, so an
// unpinned pod would build whatever release is newest, a hijacked one included. CI runs this after
// its own `pod install` of the same commit a release builds.
// Run: `node scripts/pod-pins.mts ios/Podfile.lock`.
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
type Pin = { version: string; git: string; commit: string };
const { PINNED_PODS } = require("../plugins/pinned-pods.js") as {
  PINNED_PODS: Record<string, Pin>;
};
const COMMIT = /^[0-9a-f]{40}$/;

type Lockfile = {
  /** Version of each pod, by root name. */
  versions: Map<string, string>;
  /** The pods each pod depends on, by root name. */
  dependents: Map<string, Set<string>>;
  /** The Podfile's requirement for each pod it names, by root name; "" for none. */
  requirements: Map<string, string[]>;
  /** Pods that came from a spec repo, with the repo. */
  specRepos: Map<string, string>;
  externalSources: Map<string, Map<string, string>>;
  checkoutOptions: Map<string, Map<string, string>>;
};

const root = (name: string) => name.split("/")[0] ?? name;
const unquote = (text: string) =>
  text
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .replace(/:$/, "");

/** Reads the parts of a Podfile.lock this check needs. */
export function parseLockfile(text: string): Lockfile {
  const lock: Lockfile = {
    versions: new Map(),
    dependents: new Map(),
    requirements: new Map(),
    specRepos: new Map(),
    externalSources: new Map(),
    checkoutOptions: new Map(),
  };
  let section = "";
  let group = "";
  let pod = "";
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const heading = /^([A-Z][A-Z ]*):/.exec(line);
    if (heading) {
      section = heading[1] ?? "";
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const item = /^\s*- (.*)$/.exec(line)?.[1];
    if (section === "PODS" && item !== undefined) {
      const entry = /^(\S+) \(([^)]*)\)$/.exec(unquote(item.replace(/:$/, "")));
      const name = root(entry?.[1] ?? unquote(item));
      if (indent === 2) {
        pod = name;
        if (entry?.[2]) lock.versions.set(name, entry[2]);
      } else if (name !== pod) {
        const users = lock.dependents.get(name) ?? new Set<string>();
        users.add(pod);
        lock.dependents.set(name, users);
      }
    } else if (section === "DEPENDENCIES" && item !== undefined) {
      const entry = /^(\S+)(?: \((.*)\))?$/.exec(unquote(item));
      if (!entry?.[1]) continue;
      const name = root(entry[1]);
      lock.requirements.set(name, [...(lock.requirements.get(name) ?? []), entry[2] ?? ""]);
    } else if (section === "SPEC REPOS") {
      if (item !== undefined) lock.specRepos.set(root(unquote(item)), group);
      else group = unquote(line);
    } else if (section === "EXTERNAL SOURCES" || section === "CHECKOUT OPTIONS") {
      const target = section === "EXTERNAL SOURCES" ? lock.externalSources : lock.checkoutOptions;
      if (indent === 2) {
        group = unquote(line);
        target.set(group, new Map());
      } else {
        const option = /^\s*(:\w+): (.*)$/.exec(line);
        if (option?.[1] && option[2] !== undefined) {
          target.get(group)?.set(option[1], unquote(option[2]));
        }
      }
    }
  }
  return lock;
}

/** What in the lockfile isn't pinned; empty when everything is. */
export function podPinProblems(text: string, pins: Record<string, Pin> = PINNED_PODS): string[] {
  const lock = parseLockfile(text);
  const problems: string[] = [];
  if (lock.versions.size === 0) {
    return ["The Podfile.lock lists no pods."];
  }
  for (const name of lock.versions.keys()) {
    if (!lock.specRepos.has(name) && !lock.externalSources.has(name)) {
      problems.push(`${name} has no source in the Podfile.lock.`);
    }
  }
  for (const [name, repo] of lock.specRepos) {
    problems.push(
      `${name} ${lock.versions.get(name) ?? "(no version)"} comes from the spec repo ${repo}. ` +
        "Pin its release by commit in plugins/pinned-pods.js.",
    );
  }
  for (const [name, source] of lock.externalSources) {
    if (source.has(":git")) {
      const commit = source.get(":commit") ?? "";
      if (!COMMIT.test(commit) || lock.checkoutOptions.get(name)?.get(":commit") !== commit) {
        problems.push(`${name} comes from git without a commit.`);
      }
    } else if (source.has(":http") || /^[a-z]+:\/\//i.test(source.get(":podspec") ?? "")) {
      problems.push(`${name} is downloaded from a URL, which pins nothing.`);
    } else if (!source.has(":path") && !source.has(":podspec")) {
      problems.push(`${name} comes from an external source this check doesn't know.`);
    }
  }
  for (const [name, pin] of Object.entries(pins)) {
    const source = lock.externalSources.get(name);
    if (source?.get(":git") !== pin.git || source.get(":commit") !== pin.commit) {
      problems.push(`plugins/pinned-pods.js pins ${name}, but it comes from somewhere else.`);
    } else if (lock.versions.get(name) !== pin.version) {
      problems.push(
        `plugins/pinned-pods.js says ${name} ${pin.version}, but its commit is ` +
          `${lock.versions.get(name) ?? "no version"}.`,
      );
    } else if (!lock.dependents.has(name)) {
      // A pin also installs the pod, so one nothing needs any more must go.
      problems.push(`plugins/pinned-pods.js pins ${name}, but no pod depends on it any more.`);
    }
  }
  return problems;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node scripts/pod-pins.mts <Podfile.lock>");
    process.exit(2);
  }
  const problems = podPinProblems(readFileSync(file, "utf8"));
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log(`Every pod in ${file} is pinned.`);
}

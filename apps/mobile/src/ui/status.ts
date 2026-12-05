import type { AccessState } from "../mcp/access";
import type { SyncView } from "../sync/controller";
import { hostOf } from "../sync/link";
import { agoLabel } from "./format";

/** ok: working, off: nothing set up or switched off, warn: needs a look. */
export type Tone = "ok" | "off" | "warn";

export interface StatusPart {
  readonly tone: Tone;
  readonly text: string;
  /** Quieter text after the main part, such as the server's name. */
  readonly detail?: string;
}

/** The first label of a host name: "homebox" for homebox.example.ts.net. IP addresses stay whole. */
export function shortHost(server: string): string {
  const host = hostOf(server).replace(/:\d+$/, "");
  return /^[\d.]+$/.test(host) || host.startsWith("[") ? host : (host.split(".")[0] ?? host);
}

/** The server half of the Health screen's status line. */
export function syncPart(view: SyncView, now: Date): StatusPart {
  if (!view.server) return { tone: "off", text: "Not paired" };
  const detail = shortHost(view.server);
  switch (view.status.name) {
    case "syncing":
      return { tone: "ok", text: "Syncing", detail };
    case "failed":
      return { tone: "warn", text: "Can't sync", detail };
    case "paused":
      return { tone: "warn", text: "Sync paused", detail };
    default:
      return view.lastSyncAt
        ? { tone: "ok", text: `Synced ${agoLabel(new Date(view.lastSyncAt), now)}`, detail }
        : { tone: "ok", text: "Paired", detail };
  }
}

/** The endpoint half of the Health screen's status line. */
export function endpointPart(access: AccessState): StatusPart {
  switch (access.status.name) {
    case "on":
      return { tone: "ok", text: "Endpoint on" };
    case "starting":
      return { tone: "ok", text: "Endpoint starting" };
    case "paused":
      return { tone: "off", text: "Endpoint paused" };
    case "failed":
      return { tone: "warn", text: "Endpoint stopped" };
    case "off":
      return { tone: "off", text: "Endpoint off" };
  }
}

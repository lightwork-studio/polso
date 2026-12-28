import * as Clipboard from "expo-clipboard";
import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useState, useSyncExternalStore } from "react";
import {
  // biome-ignore lint/correctness/useReactNativePlatformComponents: Polso runs on iOS only.
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Linking,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SyncError } from "../../../src/sync/client";
import type { SyncView } from "../../../src/sync/controller";
import { hostOf, parsePairingLink } from "../../../src/sync/link";
import { syncController } from "../../../src/sync/runtime";
import { whenLabel } from "../../../src/ui/format";
import {
  Dot,
  Group,
  GroupedScroll,
  Row,
  SectionFooter,
  SectionHeader,
  Spacer,
  useColors,
} from "../../../src/ui/theme";

const KEYCHAIN_PROBLEM = "Couldn't read the pairing from the Keychain. Unlock the phone.";
const SERVER_GUIDE = "https://github.com/lightwork-studio/polso/tree/main/apps/server#readme";

/** "homebox.example.ts.net" and "port 8460 · https" for the Server row. */
function serverParts(server: string): { name: string; detail: string } {
  const url = new URL(server);
  return {
    name: url.hostname,
    detail: `${url.port ? `port ${url.port} · ` : ""}${url.protocol.replace(":", "")}`,
  };
}

export default function Server() {
  const colors = useColors();
  const view = useSyncExternalStore(syncController.subscribe, syncController.getView);
  const [problem, setProblem] = useState<string>();

  // Each time the tab comes into view, for the same reason as the Agents tab's token.
  useFocusEffect(
    useCallback(() => {
      syncController.load().then(
        () => setProblem((p) => (p === KEYCHAIN_PROBLEM ? undefined : p)),
        () => setProblem(KEYCHAIN_PROBLEM),
      );
    }, []),
  );

  const pasteLink = async () => {
    setProblem(undefined);
    const link = parsePairingLink(await Clipboard.getStringAsync());
    if (!link) {
      setProblem(
        "The clipboard doesn't hold a pairing link. Copy the whole https://…/pair#… link.",
      );
      return;
    }
    router.push({ pathname: "/pair", params: { server: link.server, code: link.code } });
  };

  const unpair = (erase: boolean) => {
    setProblem(undefined);
    syncController.unpair(erase).then(
      (result) => {
        if (result === "server-forgot-phone") {
          setProblem(
            "Unpaired. The server no longer knew this phone, so Polso couldn't erase its copy; whoever runs it can, with polso-server admin erase.",
          );
        }
      },
      (error: unknown) =>
        setProblem(
          `Couldn't finish unpairing. ${error instanceof SyncError ? error.message : "Polso couldn't forget the server."}`,
        ),
    );
  };

  const confirmUnpair = (server: string) =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: `Unpair ${hostOf(server)}?`,
        message: "Polso stops sending at once. The server keeps its copy unless you erase it too.",
        options: ["Unpair", "Erase its copy and unpair", "Cancel"],
        destructiveButtonIndex: 1,
        cancelButtonIndex: 2,
      },
      (index) => {
        if (index === 0) unpair(false);
        if (index === 1) unpair(true);
      },
    );

  const resend = () =>
    Alert.alert(
      "Send everything again?",
      "The server's copy is erased first, then Polso sends your whole history. This can take a while.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Send again",
          onPress: () =>
            syncController
              .resendEverything()
              .catch(() => setProblem("Couldn't reset this phone's progress. Try again.")),
        },
      ],
    );

  if (!view.server) {
    return (
      <>
        <Stack.Screen options={{ title: "Server", unstable_headerRightItems: () => [] }} />
        <GroupedScroll>
          <Text style={[styles.lede, { color: colors.muted }]}>
            Copy your Health data to a server you run, so agents can read it around the clock, even
            while this iPhone sleeps.
          </Text>
          <SectionHeader title="Status" />
          <Group>
            <Row label="Pairing" right={<Status tone="off" text="Not paired" />} />
          </Group>
          <Spacer />
          <Group>
            <Row label="Paste pairing link" kind="action" onPress={() => void pasteLink()} />
          </Group>
          {problem ? <SectionFooter tone="warn" text={problem} /> : null}
          <SectionFooter
            text={
              "On the server, run polso-server admin pair and open the link on this iPhone, or copy it and paste it here. You'll confirm the server's name before anything is sent."
            }
          />
          <SectionHeader title="Don't have a server?" />
          <Group>
            <Row
              label="Set up the Polso server"
              sublabel="Instructions on GitHub. Runs on any computer you own."
              kind="action"
              onPress={() => void Linking.openURL(SERVER_GUIDE)}
            />
          </Group>
          <SectionFooter
            text={
              "Polso pairs only with https servers. Whoever runs the server can read everything Polso sends, so pair only with one you run or trust."
            }
          />
          <SectionHeader title="Help" />
          <Group>
            <Row label="Report a problem…" kind="action" onPress={() => router.push("/report")} />
          </Group>
        </GroupedScroll>
      </>
    );
  }

  const server = serverParts(view.server);
  const syncing = view.status.name === "syncing";
  const firstSync = syncing && !view.lastSyncAt;
  const pairedServer = view.server;

  return (
    <>
      <Stack.Screen
        options={{
          title: "Server",
          unstable_headerRightItems: () => [
            {
              type: "button",
              label: "Sync now",
              disabled: syncing,
              onPress: () => void syncController.syncNow(),
            },
          ],
        }}
      />
      <GroupedScroll>
        <SectionHeader title="Status" />
        <Group>
          <Row
            label="Server"
            right={
              <View style={styles.serverDetail}>
                <Text style={[styles.serverName, { color: colors.text }]}>{server.name}</Text>
                <Text style={[styles.serverSub, { color: colors.muted }]}>{server.detail}</Text>
              </View>
            }
          />
          <SyncRows view={view} onRetry={() => void syncController.syncNow()} />
          {view.lastSyncAt && !syncing ? (
            <Row label="Last sync" detail={whenLabel(new Date(view.lastSyncAt), new Date())} />
          ) : null}
        </Group>
        {view.skipped && view.status.name === "idle" ? (
          <SectionFooter tone="warn" text={`Not sent: ${view.skipped}`} />
        ) : null}
        {problem ? <SectionFooter tone="warn" text={problem} /> : null}
        <SectionFooter
          text={
            firstSync
              ? "The first sync sends everything once, usually in a few minutes. After that, only what changes. Keep Polso open to finish sooner; if it stops, it carries on where it left off."
              : view.status.name === "failed"
                ? "Nothing is lost. Polso keeps track of what it sent and picks up from there once the server answers."
                : "Polso sends what changed when it opens, and in the background when Health has new data, each type at most about hourly. Whoever runs this server can read everything Polso sends."
          }
        />
        <Spacer />
        <Group>
          {syncing ? null : <Row label="Send everything again…" kind="action" onPress={resend} />}
          <Row label="Unpair…" kind="destructive" onPress={() => confirmUnpair(pairedServer)} />
        </Group>
        <SectionHeader title="Help" />
        <Group>
          <Row label="Report a problem…" kind="action" onPress={() => router.push("/report")} />
        </Group>
      </GroupedScroll>
    </>
  );
}

function SyncRows({ view, onRetry }: { view: SyncView; onRetry: () => void }) {
  const colors = useColors();
  switch (view.status.name) {
    case "syncing": {
      const sent = view.status.sent;
      return (
        <Row
          label={view.lastSyncAt ? "Sending changes" : "Sending your history"}
          labelStyle={styles.semibold}
          sublabel={sent > 0 ? `${sent.toLocaleString("en-US")} records sent so far` : undefined}
          right={<ActivityIndicator color={colors.muted} />}
        />
      );
    }
    case "failed":
      return (
        <>
          <Row
            label="Couldn't sync"
            dot="warn"
            labelStyle={styles.semibold}
            sublabel={view.status.message}
          />
          <Row label="Try again" kind="action" onPress={onRetry} />
        </>
      );
    case "paused":
      return (
        <Row
          label="Paused"
          dot="warn"
          labelStyle={styles.semibold}
          sublabel={view.status.message}
        />
      );
    case "idle":
      return (
        <Row
          label="Sync"
          right={<Status tone="ok" text={view.lastSyncAt ? "Up to date" : "Not sent yet"} />}
        />
      );
    case "unpaired":
      return null;
  }
}

function Status({ tone, text }: { tone: "ok" | "off" | "warn"; text: string }) {
  const colors = useColors();
  return (
    <View style={styles.status}>
      <Dot tone={tone} />
      <Text style={[styles.statusText, { color: tone === "off" ? colors.muted : colors.text }]}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  lede: { fontSize: 15, lineHeight: 21, paddingHorizontal: 16, paddingRight: 32, paddingBottom: 4 },
  serverDetail: { alignItems: "flex-end", flexShrink: 1, maxWidth: "65%" },
  serverName: { fontSize: 17 },
  serverSub: { fontSize: 13, marginTop: 1 },
  semibold: { fontWeight: "600" },
  status: { flexDirection: "row", alignItems: "center" },
  statusText: { fontSize: 17 },
});

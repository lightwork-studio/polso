import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import { SyncError } from "../src/sync/client";
import { hostOf, parsePairingLink } from "../src/sync/link";
import { syncController } from "../src/sync/runtime";
import { sheetExit } from "../src/ui/sheet";
import { cancelItem, doneItem } from "../src/ui/stack";
import {
  Button,
  Group,
  GroupedScroll,
  Row,
  SectionFooter,
  SectionHeader,
  Spacer,
  useColors,
} from "../src/ui/theme";

function close(to: "/" | "/server" = "/") {
  const exit = sheetExit({ canDismiss: router.canDismiss(), canGoBack: router.canGoBack() }, to);
  if (exit.pop === "dismiss") router.dismiss();
  if (exit.pop === "back") router.back();
  if (exit.navigate) router.navigate(exit.navigate);
}

/**
 * Opened by a pairing link (polso://pair?server=…&code=…). Anyone can make such a link, so
 * nothing happens until the person confirms the server by name.
 */
export default function Pair() {
  const colors = useColors();
  const params = useLocalSearchParams<{ server?: string; code?: string }>();
  const link = parsePairingLink(
    `polso://pair?${new URLSearchParams({
      server: String(params.server ?? ""),
      code: String(params.code ?? ""),
    })}`,
  );
  const current = useSyncExternalStore(syncController.subscribe, syncController.getView).server;
  useEffect(() => {
    void syncController.load().catch(() => undefined);
  }, []);
  const [step, setStep] = useState<"confirm" | "pairing" | "done">("confirm");
  const [problem, setProblem] = useState<string>();
  // The server this sheet paired with. A second link can arrive while it's open, and the
  // "Paired" screen must still name the server the data goes to.
  const [paired, setPaired] = useState<string>();
  const server = String(params.server ?? "");
  const code = String(params.code ?? "");
  useEffect(() => {
    // A new link while this sheet is open starts over at the confirmation for that link.
    if (!server && !code) return;
    setStep((current) => (current === "pairing" ? current : "confirm"));
    setProblem(undefined);
  }, [server, code]);

  if (!link) {
    return (
      <>
        <Stack.Screen options={{ unstable_headerLeftItems: () => [cancelItem(() => close())] }} />
        <GroupedScroll>
          <View style={styles.hero}>
            <Text style={[styles.heroTitle, { color: colors.text }]}>Link not usable</Text>
            <Text style={[styles.heroText, { color: colors.muted }]}>
              This pairing link isn't complete, or its server doesn't use https. Make a new link on
              the server with polso-server admin pair.
            </Text>
          </View>
        </GroupedScroll>
      </>
    );
  }

  const url = new URL(link.server);

  if (step === "done" && paired) {
    return (
      <>
        <Stack.Screen
          options={{
            unstable_headerLeftItems: () => [],
            unstable_headerRightItems: () => [doneItem(() => close())],
          }}
        />
        <GroupedScroll>
          <View style={[styles.hero, styles.heroDone]}>
            <View style={[styles.tile, { backgroundColor: colors.brandSoft }]}>
              <Text style={[styles.tileGlyph, { color: colors.ok }]}>✓</Text>
            </View>
            <Text style={[styles.heroTitle, { color: colors.text }]}>Paired</Text>
            <Text style={[styles.heroText, { color: colors.muted }]}>
              Polso now sends your Health data to {new URL(paired).hostname}. The first sync has
              started and takes a few minutes; you can follow it on the Server tab.
            </Text>
          </View>
          <SectionHeader title="From now on" />
          <Group>
            <Row label="When Polso opens" detail="Sends what changed" />
            <Row label="In the background" detail="When Health has new data" />
          </Group>
          <SectionFooter
            text={
              "iOS decides when to wake Polso, at most about hourly for each type. Unpair any time on the Server tab."
            }
          />
          <Spacer height={28} />
          <Button label="Show progress" onPress={() => close("/server")} />
        </GroupedScroll>
      </>
    );
  }

  const pair = () => {
    setStep("pairing");
    setProblem(undefined);
    const pairing = link;
    syncController.pair(pairing).then(
      // The first sync runs on; the Server tab shows how far it got.
      () => {
        setPaired(pairing.server);
        setStep("done");
      },
      (error: unknown) => {
        setStep("confirm");
        setProblem(
          error instanceof SyncError ? error.message : "Couldn't save the pairing on this phone.",
        );
      },
    );
  };

  return (
    <>
      <Stack.Screen
        options={{
          unstable_headerLeftItems: () => [cancelItem(() => close(), step === "pairing")],
          unstable_headerRightItems: () => [],
          // Swiping the sheet away mustn't hide a pairing still in flight or its error.
          gestureEnabled: step !== "pairing",
        }}
      />
      <GroupedScroll>
        <View style={styles.hero}>
          <Text style={[styles.heroTitle, { color: colors.text }]} selectable>
            {url.hostname}
            {url.port ? <Text style={{ color: colors.muted }}>:{url.port}</Text> : null}
          </Text>
          <Text style={[styles.heroText, { color: colors.muted }]}>
            Pair with this server? Polso will send it a copy of your Health data and keep it up to
            date, so agents you give a token can read it.
          </Text>
        </View>
        <SectionHeader title="From the link" />
        <Group>
          <Row label="Server" detail={url.hostname} />
          <Row label="Connection" detail="https" />
          <Row label="First sync" detail="Your whole history" />
        </Group>
        <SectionFooter
          text={
            "Anyone can make a pairing link. Pair only with a server you run or trust: whoever runs it can read everything Polso sends. Polso pairs with one server at a time."
          }
        />
        {current && current !== link.server ? (
          <SectionFooter
            tone="warn"
            text={`This replaces ${hostOf(current)}, which Polso sends your data to now. That server keeps its copy; to erase it, unpair there first with Erase its copy.`}
          />
        ) : null}
        {problem ? <SectionFooter tone="warn" text={problem} /> : null}
        <Spacer height={28} />
        <Button
          label={step === "pairing" ? "Pairing…" : "Pair"}
          onPress={pair}
          disabled={step === "pairing"}
        />
      </GroupedScroll>
    </>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", paddingHorizontal: 32, paddingTop: 14, paddingBottom: 4 },
  heroDone: { paddingTop: 32 },
  heroTitle: { fontSize: 22, fontWeight: "700", textAlign: "center" },
  heroText: { fontSize: 15, lineHeight: 21, textAlign: "center", marginTop: 10 },
  tile: {
    width: 60,
    height: 60,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  tileGlyph: { fontSize: 30, fontWeight: "600" },
});

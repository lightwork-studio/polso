import { HEALTH_TYPES, type HealthType } from "@polso/mcp/health/catalog";
import { shortName } from "@polso/mcp/tools";
import * as Clipboard from "expo-clipboard";
import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  // biome-ignore lint/correctness/useReactNativePlatformComponents: Polso runs on iOS only.
  ActionSheetIOS,
  ActivityIndicator,
  AppState,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { overview } from "../../../src/health/areas";
import { healthKit } from "../../../src/health/healthkit";
import { type Preview, readPreviews } from "../../../src/health/reader";
import { backFromWelcome, firstStep, welcomeSignal } from "../../../src/health/start";
import { previewLabel, summarize } from "../../../src/health/summary";
import { agentAccess } from "../../../src/mcp/runtime";
import { syncController } from "../../../src/sync/runtime";
import { whenActive } from "../../../src/ui/active";
import { splitValue, whenLabel } from "../../../src/ui/format";
import { endpointPart, type StatusPart, syncPart } from "../../../src/ui/status";
import {
  Button,
  type Colors,
  Dot,
  Group,
  GroupedScroll,
  Row,
  SectionFooter,
  SectionHeader,
  Spacer,
  useColors,
  useToast,
} from "../../../src/ui/theme";

type Phase =
  | { name: "checking" }
  | { name: "unsupported" }
  | { name: "needsAccess" }
  | { name: "reading"; done: number; total: number }
  | { name: "done"; previews: Map<string, Preview>; readAt: Date }
  | { name: "failed"; message: string };

const ACCESS_PATH = "Settings › Health › Data Access & Devices › Polso";

export default function Health() {
  const colors = useColors();
  const [phase, setPhase] = useState<Phase>({ name: "checking" });
  const [query, setQuery] = useState("");
  const [toast, showToast] = useToast();

  const read = useCallback(async () => {
    setPhase({ name: "reading", done: 0, total: 0 });
    const previews = await readPreviews(healthKit, HEALTH_TYPES, {
      onProgress: (done, total) => setPhase({ name: "reading", done, total }),
    });
    setPhase({ name: "done", previews, readAt: new Date() });
  }, []);

  // One action at a time, so a double tap can't read twice or open the welcome twice.
  const busy = useRef(false);
  const run = useCallback(async (action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await action();
    } catch (error) {
      setPhase({ name: "failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      busy.current = false;
    }
  }, []);

  const check = useCallback(
    (answered = false) =>
      run(async () => {
        const step = await firstStep(healthKit, HEALTH_TYPES, answered);
        if (step === "unsupported") return setPhase({ name: "unsupported" });
        if (step === "welcome") {
          // The welcome asks for access, then signals this tab to read.
          setPhase({ name: "needsAccess" });
          router.navigate("/welcome");
          return;
        }
        await read();
      }),
    [read, run],
  );

  // Read once Polso is in front: a background launch for sync mustn't read (and fail to read,
  // while locked) the list the person later sees.
  useEffect(() => whenActive(AppState, () => void check()), [check]);

  // Back from the welcome, with the permission sheet answered. Focus also fires just before the
  // welcome opens; the signal isn't set then, so nothing happens.
  const phaseName = phase.name;
  useFocusEffect(
    useCallback(() => {
      if (backFromWelcome(phaseName, welcomeSignal)) void check(true);
    }, [phaseName, check]),
  );

  // Reading again rebuilds the search bar empty, so the filter goes too.
  const readAgain = () => {
    setQuery("");
    void run(read);
  };

  return (
    <>
      <Stack.Screen
        options={{
          title: "Health data",
          unstable_headerRightItems: () => [
            {
              type: "button",
              label: "Read again",
              icon: { type: "sfSymbol", name: "arrow.clockwise" },
              accessibilityLabel: "Read again",
              tintColor: colors.brand,
              disabled: phase.name !== "done" && phase.name !== "failed",
              onPress: readAgain,
            },
          ],
          headerSearchBarOptions:
            phase.name === "done"
              ? {
                  placeholder: `Search ${summarize(phase.previews).requested} types`,
                  onChangeText: (event) => setQuery(event.nativeEvent.text),
                  onCancelButtonPress: () => setQuery(""),
                  hideWhenScrolling: true,
                  tintColor: colors.brand,
                }
              : undefined,
        }}
      />
      <GroupedScroll keyboardDismissMode="on-drag">
        <StatusLine />
        {phase.name === "done" ? (
          <Readings
            previews={phase.previews}
            readAt={phase.readAt}
            query={query}
            colors={colors}
            onCopied={showToast}
            onReadAgain={readAgain}
          />
        ) : (
          <View style={styles.center}>
            {(phase.name === "checking" || phase.name === "needsAccess") && <ActivityIndicator />}
            {phase.name === "unsupported" && (
              <Text style={[styles.body, { color: colors.text }]}>
                Health data isn't available on this device.
              </Text>
            )}
            {phase.name === "reading" && (
              <>
                <ActivityIndicator />
                <Text style={[styles.note, { color: colors.muted }]}>
                  {phase.total > 0 ? `Reading ${phase.done} of ${phase.total} types` : "Reading"}
                </Text>
              </>
            )}
            {phase.name === "failed" && (
              <>
                <Text style={[styles.body, { color: colors.text }]}>
                  Polso couldn't read Health data.
                </Text>
                <Text style={[styles.note, { color: colors.muted }]}>{phase.message}</Text>
                <Spacer height={8} />
                <Button label="Try again" kind="tinted" onPress={() => void check()} />
              </>
            )}
          </View>
        )}
      </GroupedScroll>
      {toast}
    </>
  );
}

/** Both ways agents can read, in one quiet line; each half opens its tab. */
function StatusLine() {
  const colors = useColors();
  const view = useSyncExternalStore(syncController.subscribe, syncController.getView);
  const access = useSyncExternalStore(agentAccess.subscribe, agentAccess.getState);
  // The "2 min ago" moves on while the screen is open.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    void syncController.load().catch(() => undefined);
  }, []);

  const part = (status: StatusPart, href: "/server" | "/agents") => (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={[status.text, status.detail].filter(Boolean).join(", ")}
      onPress={() => router.navigate(href)}
      hitSlop={6}
      style={styles.statusPart}
    >
      <Dot tone={status.tone} />
      <Text
        style={[styles.statusText, { color: status.tone === "off" ? colors.muted : colors.text }]}
      >
        {status.text}
        {status.detail ? <Text style={{ color: colors.muted }}> · {status.detail}</Text> : null}
      </Text>
    </Pressable>
  );

  return (
    <View style={styles.statusLine}>
      {part(syncPart(view, now), "/server")}
      {part(endpointPart(access), "/agents")}
    </View>
  );
}

function Readings({
  previews,
  readAt,
  query,
  colors,
  onCopied,
  onReadAgain,
}: {
  previews: Map<string, Preview>;
  readAt: Date;
  query: string;
  colors: Colors;
  onCopied: (text: string) => void;
  onReadAgain: () => void;
}) {
  const [showNoData, setShowNoData] = useState(false);
  const wanted = query.trim().toLowerCase();
  const matches = useCallback(
    (type: HealthType) => !wanted || type.label.toLowerCase().includes(wanted),
    [wanted],
  );
  const { sections, noData } = useMemo(() => overview(HEALTH_TYPES, previews), [previews]);
  const summary = summarize(previews);

  if (summary.withData === 0 && !wanted) {
    return (
      <>
        <Spacer height={10} />
        <Group>
          <View style={styles.emptyCard}>
            <Text style={[styles.emptyKicker, { color: colors.muted }]}>Latest values</Text>
            <Text style={[styles.emptyTitle, { color: colors.text }]}>No data to show</Text>
            <Text style={[styles.note, { color: colors.muted }]}>
              Polso can't see a value in any of the {summary.requested} types. Either nothing is
              recorded yet, or Polso's access is turned off. Health doesn't tell apps which.
            </Text>
          </View>
        </Group>
        <SectionHeader title="Check access" />
        <Group>
          <Row label={ACCESS_PATH} labelStyle={styles.small} />
          <Row label="Types asked for" detail={String(summary.requested)} />
          <Row label="Last read" detail={whenLabel(readAt, new Date())} />
        </Group>
        <Spacer height={26} />
        <Button label="Open Settings" kind="tinted" onPress={() => void Linking.openSettings()} />
        <Spacer height={6} />
        <Button label="Read again" kind="plain" onPress={onReadAgain} />
      </>
    );
  }

  const copyMenu = (type: HealthType, preview: Preview | undefined) => {
    const value = preview?.status === "value" ? preview.text : undefined;
    const options = [...(value ? ["Copy value"] : []), "Copy type name", "Cancel"];
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: type.label,
        options,
        cancelButtonIndex: options.length - 1,
        tintColor: colors.brand,
      },
      (index) => {
        const choice = options[index];
        const text =
          choice === "Copy value"
            ? value
            : choice === "Copy type name"
              ? shortName(type.id)
              : undefined;
        if (!text) return;
        void Clipboard.setStringAsync(text).then(
          () => onCopied(choice === "Copy value" ? "Value copied" : "Type name copied"),
          () => onCopied("Couldn't copy"),
        );
      },
    );
  };

  const now = new Date();
  const shownSections = sections
    .map((section) => ({ ...section, rows: section.rows.filter(matches) }))
    .filter((section) => section.rows.length > 0);
  const shownNoData = noData.filter(matches);

  return (
    <>
      {shownSections.map((section) => (
        <View key={section.area}>
          <SectionHeader
            title={section.area}
            right={wanted ? undefined : `${section.withData} of ${section.requested}`}
          />
          <Group>
            {section.rows.map((type) => (
              <Reading
                key={type.id}
                type={type}
                preview={previews.get(type.id)}
                now={now}
                colors={colors}
                onLongPress={() => copyMenu(type, previews.get(type.id))}
              />
            ))}
          </Group>
        </View>
      ))}
      {shownNoData.length > 0 && (
        <>
          <SectionHeader title="No data" right={`${shownNoData.length} types`} />
          <Group>
            {showNoData || wanted ? (
              shownNoData.map((type) => (
                <Row
                  key={type.id}
                  label={type.label}
                  detail={previewLabel(previews.get(type.id) ?? { status: "empty" })}
                  kind="dimmed"
                  onLongPress={() => copyMenu(type, undefined)}
                />
              ))
            ) : (
              <Row
                label={noDataSummary(shownNoData)}
                labelStyle={{ ...styles.small, color: colors.muted }}
                right={<Text style={[styles.chevron, { color: colors.faint }]}>›</Text>}
                onPress={() => setShowNoData(true)}
                accessibilityLabel={`${shownNoData.length} types without data. Show them.`}
              />
            )}
          </Group>
          <SectionFooter
            text={`Nothing recorded, or turned off for Polso. Health doesn't tell apps which. Check in ${ACCESS_PATH}.`}
          />
        </>
      )}
      {wanted && shownSections.length === 0 && shownNoData.length === 0 && (
        <View style={styles.center}>
          <Text style={[styles.note, { color: colors.muted }]}>
            No type matches “{query.trim()}”.
          </Text>
        </View>
      )}
    </>
  );
}

/** "Blood glucose, body temperature, headache, height and 18 more". */
function noDataSummary(types: readonly HealthType[]): string {
  const names = types.slice(0, 4).map((t, i) => (i === 0 ? t.label : t.label.toLowerCase()));
  const rest = types.length - names.length;
  return rest > 0 ? `${names.join(", ")} and ${rest} more` : names.join(", ");
}

function Reading({
  type,
  preview,
  now,
  colors,
  onLongPress,
}: {
  type: HealthType;
  preview?: Preview;
  now: Date;
  colors: Colors;
  onLongPress: () => void;
}) {
  const hasValue = preview?.status === "value";
  const value = hasValue ? splitValue(preview.text) : undefined;
  const when = hasValue && preview.date ? whenLabel(preview.date, now) : undefined;
  return (
    <Pressable
      onLongPress={onLongPress}
      accessibilityRole="text"
      accessibilityHint="Touch and hold to copy"
      style={({ pressed }) => [styles.reading, pressed && { backgroundColor: colors.fill }]}
    >
      <View style={styles.readingText}>
        <Text style={[styles.readingLabel, { color: colors.text }]}>{type.label}</Text>
        {when ? <Text style={[styles.readingWhen, { color: colors.muted }]}>{when}</Text> : null}
      </View>
      {value ? (
        <Text style={[styles.readingNumber, { color: colors.text }]} numberOfLines={2}>
          {value.number}
          {value.unit ? (
            <Text style={[styles.readingUnit, { color: colors.muted }]}> {value.unit}</Text>
          ) : null}
        </Text>
      ) : (
        <Text style={[styles.readingNone, { color: colors.faint }]}>
          {previewLabel(preview ?? { status: "empty" })}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", gap: 12, padding: 32 },
  body: { fontSize: 17, lineHeight: 24, textAlign: "center" },
  note: { fontSize: 15, lineHeight: 21 },
  small: { fontSize: 15 },
  statusLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 16,
    rowGap: 4,
    paddingHorizontal: 16,
    paddingBottom: 4,
  },
  statusPart: { flexDirection: "row", alignItems: "center" },
  statusText: { fontSize: 13 },
  emptyCard: { padding: 16, gap: 4 },
  emptyKicker: { fontSize: 13 },
  emptyTitle: { fontSize: 22, fontWeight: "700", marginBottom: 4 },
  chevron: { fontSize: 22, marginTop: -2 },
  reading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 58,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  readingText: { flex: 1, minWidth: 0 },
  readingLabel: { fontSize: 17 },
  readingWhen: { fontSize: 13, marginTop: 2 },
  readingNumber: {
    fontSize: 20,
    fontWeight: "600",
    textAlign: "right",
    maxWidth: "50%",
    fontVariant: ["tabular-nums"],
  },
  readingUnit: { fontSize: 15, fontWeight: "400" },
  readingNone: { fontSize: 16, textAlign: "right", maxWidth: "50%" },
});

import { HEALTH_TYPES } from "@polso/mcp/health/catalog";
import { router } from "expo-router";
import { useRef, useState } from "react";
import { Image, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { requestReadAccess } from "../src/health/reader";
import { healthSource } from "../src/health/source";
import { welcomeSignal } from "../src/health/start";
import { Button, useColors } from "../src/ui/theme";

const FEATURES = [
  {
    title: "From this iPhone",
    text: "Switch on agent access and agents on your network read over MCP while Polso is open.",
  },
  {
    title: "From your own server",
    text: "Pair a server you run and agents can read around the clock, even while the phone sleeps.",
  },
  {
    title: "Read only",
    text: "Polso never writes to Health. Your Health data stays on this iPhone until you turn one of these on.",
  },
];

/** First run: what Polso is, then the Health permission sheet. The Health tab opens it. */
export default function Welcome() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [problem, setProblem] = useState<string>();
  const busy = useRef(false);

  const choose = async () => {
    if (busy.current) return;
    busy.current = true;
    setProblem(undefined);
    try {
      await requestReadAccess(healthSource, HEALTH_TYPES);
      // The Health tab reads what was allowed once it's back in front.
      welcomeSignal.answer();
      if (router.canGoBack()) router.back();
      else router.replace("/");
    } catch (error) {
      setProblem(
        `Polso couldn't ask for Health access. ${error instanceof Error ? error.message : ""}`.trim(),
      );
    } finally {
      busy.current = false;
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background, paddingTop: insets.top }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <Image
          source={require("../assets/icon.png")}
          style={styles.icon}
          accessibilityIgnoresInvertColors
          accessibilityLabel="Polso"
        />
        <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
          Polso
        </Text>
        <Text style={[styles.sub, { color: colors.muted }]}>
          Your AI agents can answer questions about your Apple Health data. Polso gives them read
          access, on your terms.
        </Text>
        {FEATURES.map((feature) => (
          <View key={feature.title} style={styles.feature}>
            <View style={[styles.bullet, { backgroundColor: colors.brand }]} />
            <View style={styles.featureText}>
              <Text style={[styles.featureTitle, { color: colors.text }]}>{feature.title}</Text>
              <Text style={[styles.featureBody, { color: colors.muted }]}>{feature.text}</Text>
            </View>
          </View>
        ))}
      </ScrollView>
      <View style={[styles.bottom, { paddingBottom: insets.bottom + 16 }]}>
        {problem ? (
          <Text style={[styles.fine, { color: colors.warn }]}>{problem}</Text>
        ) : (
          <Text style={[styles.fine, { color: colors.muted }]}>
            Next, iOS asks which Health data Polso may read. You can change it later in Settings.
          </Text>
        )}
        <Button label="Choose Health data" onPress={() => void choose()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: 32, paddingTop: 56, paddingBottom: 24 },
  icon: { width: 76, height: 76, borderRadius: 18 },
  title: { fontSize: 34, fontWeight: "700", marginTop: 22, marginBottom: 6 },
  sub: { fontSize: 17, lineHeight: 24 },
  feature: { flexDirection: "row", gap: 16, marginTop: 26 },
  bullet: { width: 8, height: 8, borderRadius: 4, marginTop: 8 },
  featureText: { flex: 1 },
  featureTitle: { fontSize: 17, fontWeight: "600", marginBottom: 2 },
  featureBody: { fontSize: 15, lineHeight: 21 },
  bottom: { paddingTop: 8 },
  fine: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    paddingHorizontal: 36,
    paddingBottom: 16,
  },
});

import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { AppState } from "react-native";
import { startSentry } from "../src/diagnostics/sentry";
import { agentAccess } from "../src/mcp/runtime";
import { useScreenshotScene } from "../src/screenshots/scene";
import { syncController } from "../src/sync/runtime";
import { useColors } from "../src/ui/theme";

// Crash reports start before anything else runs, so a crash at launch is reported too.
startSentry();

// A pairing link opened from a cold start still has the tabs to go back to.
export const unstable_settings = { initialRouteName: "(tabs)" };

export default function RootLayout() {
  const colors = useColors();
  useScreenshotScene();

  useEffect(() => {
    // A paired phone sends what changed when Polso starts and whenever it comes to the front.
    void syncController.sync();
    const subscription = AppState.addEventListener("change", (state) => {
      // Agent access serves only while Polso is in front; iOS suspends it soon after it leaves.
      // "inactive" (Control Center, an incoming call) doesn't count as leaving.
      void agentAccess.setForeground(state !== "background");
      if (state === "active") void syncController.sync();
    });
    return () => subscription.remove();
  }, []);

  const sheet = {
    presentation: "formSheet" as const,
    sheetGrabberVisible: true,
    sheetAllowedDetents: [1] as number[],
    contentStyle: { backgroundColor: colors.background },
    headerStyle: { backgroundColor: colors.background },
    headerTintColor: colors.brand,
    headerTitleStyle: { color: colors.text },
    headerShadowVisible: false,
  };

  return (
    <>
      <StatusBar style="auto" />
      <Stack screenOptions={{ contentStyle: { backgroundColor: colors.background } }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen
          name="welcome"
          options={{ presentation: "fullScreenModal", headerShown: false, gestureEnabled: false }}
        />
        <Stack.Screen name="pair" options={{ ...sheet, title: "Pair server" }} />
        <Stack.Screen name="agent-setup" options={{ ...sheet, title: "Set up an agent" }} />
        <Stack.Screen name="report" options={{ ...sheet, title: "Report a problem" }} />
      </Stack>
    </>
  );
}

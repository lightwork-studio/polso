import { router } from "expo-router";
import { useEffect } from "react";
import { Settings } from "react-native";
import { isScene, type Scene } from "./gate";
import { screenshotMode } from "./mode";

/** Launch arguments land in the app's user defaults: `simctl launch … -polsoScene agents`. */
const SCENE_SETTING = "polsoScene";

/** The tab each scene opens; the setup sheet opens over the Agents tab, as when tapped there. */
const TABS = {
  health: "/",
  agents: "/agents",
  setup: "/agents",
  server: "/server",
  welcome: "/welcome",
} as const satisfies Record<Scene, string>;

function open(scene: Scene): void {
  if (scene !== "health") router.navigate(TABS[scene]);
  if (scene === "setup") {
    setTimeout(() => router.push({ pathname: "/agent-setup", params: { tab: "claude" } }), 800);
  }
}

/** In a screenshot build, opens the screen Polso was launched with. Elsewhere it does nothing. */
export function useScreenshotScene(): void {
  useEffect(() => {
    if (!screenshotMode) return;
    const scene: unknown = Settings.get(SCENE_SETTING);
    if (!isScene(scene)) return;
    // After the first frame, once the navigator can take it.
    const timer = setTimeout(() => open(scene), 500);
    return () => clearTimeout(timer);
  }, []);
}

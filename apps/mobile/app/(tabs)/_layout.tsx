import { NativeTabs } from "expo-router/unstable-native-tabs";
import { useColors } from "../../src/ui/theme";

export default function TabsLayout() {
  const colors = useColors();
  return (
    <NativeTabs tintColor={colors.brand}>
      <NativeTabs.Trigger name="(health)">
        <NativeTabs.Trigger.Icon
          sf={{ default: "heart.text.square", selected: "heart.text.square.fill" }}
        />
        {/* biome-ignore lint/correctness/noReactNativeRawText: NativeTabs takes the label as its child. */}
        <NativeTabs.Trigger.Label>Health</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="agents">
        <NativeTabs.Trigger.Icon sf="dot.radiowaves.left.and.right" />
        {/* biome-ignore lint/correctness/noReactNativeRawText: NativeTabs takes the label as its child. */}
        <NativeTabs.Trigger.Label>Agents</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="server">
        <NativeTabs.Trigger.Icon sf={{ default: "server.rack", selected: "server.rack" }} />
        {/* biome-ignore lint/correctness/noReactNativeRawText: NativeTabs takes the label as its child. */}
        <NativeTabs.Trigger.Label>Server</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}

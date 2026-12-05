import { Stack } from "expo-router";
import { Mark, useColors } from "./theme";

/** Each tab's stack: a large title that collapses on scroll, with the Polso mark on the left. */
export function TabStack() {
  const colors = useColors();
  return (
    <Stack
      screenOptions={{
        headerLargeTitle: true,
        headerLargeTitleShadowVisible: false,
        headerShadowVisible: false,
        headerTransparent: false,
        headerStyle: { backgroundColor: colors.background },
        headerLargeStyle: { backgroundColor: colors.background },
        headerTitleStyle: { color: colors.text },
        headerLargeTitleStyle: { color: colors.text },
        headerTintColor: colors.brand,
        headerBlurEffect: "systemChromeMaterial",
        headerLeft: () => <Mark />,
        contentStyle: { backgroundColor: colors.background },
      }}
    />
  );
}

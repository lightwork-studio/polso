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
        // Bar buttons sit on glass on iOS 26, where the brand red is too faint: they use the text colour.
        headerTintColor: colors.text,
        headerBlurEffect: "systemChromeMaterial",
        // A custom view gets a glass capsule on iOS 26 unless it asks not to.
        unstable_headerLeftItems: () => [
          { type: "custom", element: <Mark />, hidesSharedBackground: true },
        ],
        contentStyle: { backgroundColor: colors.background },
      }}
    />
  );
}

/** The system Cancel button for a sheet's navigation bar. */
export const cancelItem = (onPress: () => void, disabled = false) =>
  ({ type: "button", label: "Cancel", onPress, disabled }) as const;

/** The system Done button for a sheet's navigation bar. */
export const doneItem = (onPress: () => void) =>
  ({ type: "button", label: "Done", variant: "done", onPress }) as const;

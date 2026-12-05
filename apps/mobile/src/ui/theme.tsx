import {
  Children,
  isValidElement,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Image,
  Pressable,
  ScrollView,
  type ScrollViewProps,
  StyleSheet,
  Text,
  type TextStyle,
  useColorScheme,
  View,
} from "react-native";
import type { Tone } from "./status";

// Warm paper behind white grouped cards, ink text, and the icon's red as the one brand colour.
// Green and amber appear only as small status marks, so a problem never looks like the brand.
const lightColors = {
  background: "#F3F1ED",
  card: "#FFFFFF",
  text: "#1A1A1E",
  muted: "#77736B",
  faint: "#A9A59D",
  separator: "#E7E3DB",
  brand: "#D23C2E",
  brandSoft: "#FBE9E6",
  ok: "#2F9A5A",
  warn: "#B86E00",
  fill: "#ECE9E3",
  code: "#F6F4F0",
};
const darkColors: Colors = {
  background: "#121214",
  card: "#1E1E21",
  text: "#F2EDE4",
  muted: "#9C978F",
  faint: "#6A665F",
  separator: "#2E2E33",
  brand: "#F0604E",
  brandSoft: "#3A201C",
  ok: "#4CC07A",
  warn: "#F0A63A",
  fill: "#2A2A2E",
  code: "#19191B",
};
export type Colors = typeof lightColors;

export function useColors(): Colors {
  return useColorScheme() === "dark" ? darkColors : lightColors;
}

export const toneColor = (tone: Tone, colors: Colors) =>
  tone === "ok" ? colors.ok : tone === "warn" ? colors.warn : colors.faint;

/** The app mark for navigation bars: the icon, small. */
export function Mark() {
  return (
    <Image
      source={require("../../assets/icon.png")}
      style={styles.mark}
      accessibilityIgnoresInvertColors
      accessible={false}
    />
  );
}

/** A scrolling screen on the grouped background, under a large title. */
export function GroupedScroll({ children, ...props }: ScrollViewProps & { children: ReactNode }) {
  const colors = useColors();
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.scroll}
      {...props}
    >
      {children}
    </ScrollView>
  );
}

export function SectionHeader({ title, right }: { title: string; right?: string }) {
  const colors = useColors();
  return (
    <View style={styles.sectionHeader} accessibilityRole="header">
      <Text style={[styles.sectionTitle, { color: colors.muted }]}>{title}</Text>
      {right ? <Text style={[styles.sectionRight, { color: colors.muted }]}>{right}</Text> : null}
    </View>
  );
}

export function SectionFooter({ text, tone }: { text: string; tone?: "warn" }) {
  const colors = useColors();
  return (
    <Text style={[styles.footer, { color: tone === "warn" ? colors.warn : colors.muted }]}>
      {text}
    </Text>
  );
}

/** A white inset card; its children are rows, separated by hairlines. */
export function Group({ children }: { children: ReactNode }) {
  const colors = useColors();
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View style={[styles.group, { backgroundColor: colors.card }]}>
      {rows.map((row, index) => (
        <View key={row.key}>
          {index > 0 && <View style={[styles.separator, { backgroundColor: colors.separator }]} />}
          {row}
        </View>
      ))}
    </View>
  );
}

export interface RowProps {
  label: string;
  /** Smaller text under the label. */
  sublabel?: string;
  /** Grey text on the right. */
  detail?: string;
  /** Anything else on the right, after the detail. */
  right?: ReactNode;
  /** "action" and "destructive" rows are tinted buttons; "dimmed" rows are placeholders. */
  kind?: "default" | "action" | "destructive" | "dimmed";
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  /** A coloured dot before the label. */
  dot?: Tone;
  labelStyle?: TextStyle;
  accessibilityLabel?: string;
}

export function Row({
  label,
  sublabel,
  detail,
  right,
  kind = "default",
  onPress,
  onLongPress,
  disabled,
  dot,
  labelStyle,
  accessibilityLabel,
}: RowProps) {
  const colors = useColors();
  const tinted = kind === "action" || kind === "destructive";
  const labelColor = tinted ? colors.brand : kind === "dimmed" ? colors.faint : colors.text;
  const content = (
    <>
      <View style={styles.rowText}>
        <View style={styles.rowLabelLine}>
          {dot ? <Dot tone={dot} /> : null}
          <Text style={[styles.rowLabel, { color: labelColor }, labelStyle]}>{label}</Text>
        </View>
        {sublabel ? (
          <Text style={[styles.rowSublabel, { color: colors.muted }]}>{sublabel}</Text>
        ) : null}
      </View>
      {detail ? (
        <Text
          style={[styles.rowDetail, { color: kind === "dimmed" ? colors.faint : colors.muted }]}
          numberOfLines={2}
        >
          {detail}
        </Text>
      ) : null}
      {right}
    </>
  );
  if (!onPress && !onLongPress) return <View style={styles.row}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.row,
        pressed && { backgroundColor: colors.fill },
        disabled && { opacity: 0.4 },
      ]}
    >
      {content}
    </Pressable>
  );
}

export function Dot({ tone }: { tone: Tone }) {
  const colors = useColors();
  return <View style={[styles.dot, { backgroundColor: toneColor(tone, colors) }]} />;
}

/** A small tinted text button for the right end of a row. */
export function RowButton({
  label,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      hitSlop={10}
      onPress={onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
    >
      <Text style={[styles.rowButton, { color: colors.brand }]}>{label}</Text>
    </Pressable>
  );
}

/** A tinted text button for navigation bars. */
export function HeaderButton({
  label,
  onPress,
  disabled,
  bold,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  bold?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      hitSlop={10}
      onPress={onPress}
      style={({ pressed }) => ({ opacity: disabled ? 0.35 : pressed ? 0.5 : 1 })}
    >
      <Text style={[styles.headerButton, { color: colors.brand }, bold && styles.bold]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A full-width button: filled for the main action, tinted or plain for the others. */
export function Button({
  label,
  onPress,
  kind = "filled",
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  kind?: "filled" | "tinted" | "plain";
  disabled?: boolean;
}) {
  const colors = useColors();
  const background =
    kind === "filled" ? colors.brand : kind === "tinted" ? colors.brandSoft : "transparent";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: background, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 },
      ]}
    >
      <Text
        style={[
          styles.buttonLabel,
          { color: kind === "filled" ? "#FFFFFF" : colors.brand },
          kind === "plain" && styles.medium,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** A short confirmation that floats above the tab bar, such as "Address copied". */
export function useToast(): [ReactNode, (text: string) => void] {
  const colors = useColors();
  const [text, setText] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = useCallback((next: string) => {
    clearTimeout(timer.current);
    setText(next);
    timer.current = setTimeout(() => setText(undefined), 1800);
  }, []);
  const node = text ? (
    <View pointerEvents="none" style={styles.toastWrap} accessibilityLiveRegion="polite">
      <Text style={[styles.toast, { backgroundColor: colors.text, color: colors.card }]}>
        {text}
      </Text>
    </View>
  ) : null;
  return [node, show];
}

export const Spacer = ({ height = 22 }: { height?: number }) => <View style={{ height }} />;

const styles = StyleSheet.create({
  mark: { width: 26, height: 26, borderRadius: 6 },
  scroll: { paddingBottom: 40 },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingHorizontal: 32,
    paddingTop: 20,
    paddingBottom: 7,
  },
  sectionTitle: { fontSize: 13, fontWeight: "600" },
  sectionRight: { fontSize: 13 },
  footer: { fontSize: 13, lineHeight: 18, paddingHorizontal: 32, paddingTop: 7 },
  group: { marginHorizontal: 16, borderRadius: 12, overflow: "hidden" },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  rowText: { flex: 1, minWidth: 0 },
  rowLabelLine: { flexDirection: "row", alignItems: "center" },
  rowLabel: { fontSize: 17, flexShrink: 1 },
  rowSublabel: { fontSize: 13, marginTop: 2, lineHeight: 17 },
  rowDetail: { fontSize: 17, textAlign: "right", flexShrink: 1, maxWidth: "60%" },
  rowButton: { fontSize: 15, fontWeight: "600" },
  dot: { width: 8, height: 8, borderRadius: 4, marginRight: 7 },
  headerButton: { fontSize: 17 },
  bold: { fontWeight: "600" },
  button: {
    height: 50,
    borderRadius: 13,
    marginHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonLabel: { fontSize: 17, fontWeight: "600" },
  medium: { fontWeight: "500" },
  toastWrap: { position: "absolute", left: 0, right: 0, bottom: 24, alignItems: "center" },
  toast: {
    fontSize: 15,
    fontWeight: "600",
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 22,
    overflow: "hidden",
  },
});

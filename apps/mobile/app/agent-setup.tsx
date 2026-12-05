import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { agentAccess } from "../src/mcp/runtime";
import { claudeCodeCommand, endpointUrl, jsonConfig } from "../src/mcp/setup";
import { useAddress } from "../src/ui/address";
import {
  Button,
  Group,
  GroupedScroll,
  HeaderButton,
  Row,
  SectionFooter,
  SectionHeader,
  Spacer,
  useColors,
  useToast,
} from "../src/ui/theme";

type Tab = "claude" | "json";

/** A sheet with the text to paste into an agent's setup, for the endpoint on this phone. */
export default function AgentSetup() {
  const colors = useColors();
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<Tab>(params.tab === "json" ? "json" : "claude");
  const state = useSyncExternalStore(agentAccess.subscribe, agentAccess.getState);
  const url = endpointUrl(useAddress(state.status.name === "on"));
  const token = state.token;
  const [toast, showToast] = useToast();

  const text =
    url && token
      ? tab === "claude"
        ? claudeCodeCommand(url, token)
        : jsonConfig(url, token)
      : undefined;
  // Shown with the token shortened; the copy has it whole.
  const shown =
    text && token ? text.replace(token, `${token.slice(0, 6)}…${token.slice(-4)}`) : undefined;
  const what = tab === "claude" ? "Command" : "Config";

  const copy = () => {
    if (!text) return;
    void Clipboard.setStringAsync(text).then(
      () => showToast(`${what} copied`),
      () => showToast(`Couldn't copy the ${what.toLowerCase()}`),
    );
  };

  return (
    <>
      <Stack.Screen
        options={{
          headerRight: () => <HeaderButton label="Done" bold onPress={() => router.back()} />,
        }}
      />
      <GroupedScroll>
        <View
          style={[styles.segments, { backgroundColor: colors.fill }]}
          accessibilityRole="tablist"
        >
          {(["claude", "json"] as const).map((option) => {
            const on = option === tab;
            return (
              <Pressable
                key={option}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                onPress={() => setTab(option)}
                style={[styles.segment, on && [styles.segmentOn, { backgroundColor: colors.card }]]}
              >
                <Text style={[styles.segmentLabel, { color: colors.text }, on && styles.bold]}>
                  {option === "claude" ? "Claude Code" : "JSON config"}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <SectionFooter
          text={
            tab === "claude"
              ? "Run this on the computer your agent uses. It adds Polso as an MCP server."
              : "Add this to your MCP client's configuration, under its MCP servers."
          }
        />
        <Spacer height={10} />
        {shown ? (
          <Text
            selectable
            style={[
              styles.code,
              { backgroundColor: colors.code, borderColor: colors.separator, color: colors.text },
            ]}
          >
            {shown}
          </Text>
        ) : (
          <SectionFooter
            tone="warn"
            text={
              "Switch on agent access and join a Wi-Fi network first, so Polso has an address to give."
            }
          />
        )}
        <Spacer height={18} />
        <Button label={`Copy ${what.toLowerCase()}`} onPress={copy} disabled={!text} />
        <SectionFooter
          text={
            "It contains your token. It stays on the clipboard until you copy something else, and Universal Clipboard can pass it to your other Apple devices."
          }
        />
        <SectionHeader title="Good to know" />
        <Group>
          <Row
            label="Requests travel unencrypted. Use your own Wi-Fi, or Tailscale on any other network."
            labelStyle={styles.small}
          />
          <Row
            label="Agents can only read. Web pages can't reach Polso, even with the token."
            labelStyle={styles.small}
          />
        </Group>
      </GroupedScroll>
      {toast}
    </>
  );
}

const styles = StyleSheet.create({
  segments: {
    flexDirection: "row",
    marginHorizontal: 16,
    marginTop: 8,
    height: 34,
    borderRadius: 9,
    padding: 2,
  },
  segment: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 7 },
  segmentOn: {
    shadowColor: "#000",
    shadowOpacity: 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  segmentLabel: { fontSize: 14, fontWeight: "500" },
  bold: { fontWeight: "600" },
  code: {
    marginHorizontal: 16,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    fontFamily: "Menlo",
    fontSize: 13,
    lineHeight: 20,
    overflow: "hidden",
  },
  small: { fontSize: 15 },
});

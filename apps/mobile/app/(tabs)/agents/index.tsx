import * as Clipboard from "expo-clipboard";
import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Alert, StyleSheet, Switch, Text, View } from "react-native";
import { MCP_PORT } from "../../../src/mcp/access";
import { agentAccess } from "../../../src/mcp/runtime";
import { endpointUrl } from "../../../src/mcp/setup";
import { useAddress } from "../../../src/ui/address";
import {
  Group,
  GroupedScroll,
  Row,
  RowButton,
  SectionFooter,
  SectionHeader,
  Spacer,
  useColors,
  useToast,
} from "../../../src/ui/theme";

export default function Agents() {
  const colors = useColors();
  const state = useSyncExternalStore(agentAccess.subscribe, agentAccess.getState);
  const { status, token } = state;
  const serving = status.name === "on";
  const url = endpointUrl(useAddress(serving));
  const [tokenProblem, setTokenProblem] = useState(false);
  const [toast, showToast] = useToast();

  // Each time the tab comes into view: tabs mount at launch, which can be a background launch
  // with the phone locked, when the Keychain refuses.
  useFocusEffect(
    useCallback(() => {
      void agentAccess.loadToken().then(
        () => setTokenProblem(false),
        () => setTokenProblem(true),
      );
    }, []),
  );
  // A token that loads later (say, on switching on) settles an earlier Keychain failure.
  useEffect(() => {
    if (token) setTokenProblem(false);
  }, [token]);

  const copy = (what: string, text: string) =>
    void Clipboard.setStringAsync(text).then(
      () => showToast(`${what} copied`),
      () => showToast(`Couldn't copy the ${what.toLowerCase()}`),
    );

  const regenerate = () =>
    Alert.alert("Make a new token?", "Agents using the current token lose access.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "New token",
        style: "destructive",
        onPress: () => void agentAccess.regenerate().catch(() => undefined),
      },
    ]);

  const statusRow = () => {
    switch (status.name) {
      case "on":
        return (
          <Row
            label="Serving"
            dot="ok"
            sublabel="The screen stays awake. Leaving Polso pauses it."
          />
        );
      case "starting":
        return <Row label="Starting…" dot="ok" />;
      case "paused":
        return <Row label="Paused" dot="off" sublabel="Polso is in the background." />;
      case "failed":
        return <Row label="Stopped" dot="warn" sublabel={status.message} />;
      case "off":
        return null;
    }
  };

  const setupDisabled = !url || !token;
  const openSetup = (tab: "claude" | "json") =>
    router.push({ pathname: "/agent-setup", params: { tab } });

  return (
    <>
      <Stack.Screen options={{ title: "Agents" }} />
      <GroupedScroll>
        <Spacer height={8} />
        <Group>
          <Row
            label="Serve on this iPhone"
            right={
              <Switch
                accessibilityLabel="Serve on this iPhone"
                value={state.enabled}
                disabled={status.name === "starting"}
                trackColor={{ true: colors.brand }}
                onValueChange={(on) => void agentAccess.setEnabled(on).catch(() => undefined)}
              />
            }
          />
          {statusRow()}
        </Group>
        {status.name === "off" || status.name === "failed" ? (
          <SectionFooter
            text={
              "Agents on your network read your Health data over MCP, only while Polso is open and in front. Access is off every time Polso starts."
            }
          />
        ) : null}

        <SectionHeader title="Address" />
        <Group>
          {!serving ? (
            <Row label="Wi-Fi" detail="Shown while serving" kind="dimmed" />
          ) : url ? (
            <Row
              label={url}
              labelStyle={styles.address}
              sublabel="Wi-Fi"
              right={
                <RowButton
                  label="Copy"
                  accessibilityLabel="Copy address"
                  onPress={() => copy("Address", url)}
                />
              }
            />
          ) : (
            <Row label="Wi-Fi" sublabel="Join a Wi-Fi network to get an address." kind="dimmed" />
          )}
          {serving ? (
            <Row
              label="Tailscale"
              sublabel={`Use this iPhone's Tailscale address, port ${MCP_PORT}, path /mcp`}
            />
          ) : null}
        </Group>

        <SectionHeader title="Token" />
        <Group>
          {token ? (
            <Row
              label={`••••••••••••${token.slice(-4)}`}
              labelStyle={styles.address}
              right={
                <RowButton
                  label="Copy"
                  accessibilityLabel="Copy token"
                  onPress={() => copy("Token", token)}
                />
              }
            />
          ) : (
            <Row label={tokenProblem ? "Couldn't read the token" : "No token yet"} kind="dimmed" />
          )}
          <Row label="New token…" kind="destructive" onPress={regenerate} />
        </Group>
        <SectionFooter
          tone={tokenProblem ? "warn" : undefined}
          text={
            tokenProblem
              ? "Couldn't read the token from the Keychain. Unlock the phone and open this screen again."
              : "Agents send the token with every request. It's kept in this iPhone's Keychain and never leaves it unless you copy it."
          }
        />

        {serving ? (
          <>
            <SectionHeader title="Set up an agent" />
            <Group>
              <Row
                label="Claude Code command"
                right={<Chevron />}
                disabled={setupDisabled}
                onPress={() => openSetup("claude")}
              />
              <Row
                label="JSON config"
                right={<Chevron />}
                disabled={setupDisabled}
                onPress={() => openSetup("json")}
              />
            </Group>
          </>
        ) : (
          <>
            <SectionHeader title="Nothing is listening" />
            <SectionFooter text={"While access is off, nothing on any network can reach Polso."} />
          </>
        )}
      </GroupedScroll>
      {toast}
    </>
  );
}

function Chevron() {
  const colors = useColors();
  return (
    <View accessible={false}>
      <Text style={[styles.chevron, { color: colors.faint }]}>›</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  address: { fontSize: 16, fontWeight: "500" },
  chevron: { fontSize: 22, marginTop: -2 },
});

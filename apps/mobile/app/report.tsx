import * as Sentry from "@sentry/react-native";
import * as ImagePicker from "expo-image-picker";
import { router, Stack } from "expo-router";
import { useState } from "react";
import { Image, Linking, StyleSheet, TextInput, View } from "react-native";
import {
  draftProblem,
  mailtoLink,
  problemText,
  type ReportDraft,
  type Screenshot,
  SUPPORT_EMAIL,
  toFeedback,
} from "../src/diagnostics/report";
import { reportsEnabled } from "../src/diagnostics/sentry";
import { cancelItem, doneItem } from "../src/ui/stack";
import {
  Button,
  Group,
  GroupedScroll,
  Row,
  SectionFooter,
  SectionHeader,
  Spacer,
  useColors,
} from "../src/ui/theme";

type Step = "edit" | "sent" | "failed";

/**
 * Sends what the person writes to Polso's developer. Opened from the Server tab. Nothing is
 * attached unless they pick it, and a screenshot can show Health data, so the sheet says so.
 */
export default function Report() {
  const colors = useColors();
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");
  const [screenshot, setScreenshot] = useState<Screenshot & { uri: string }>();
  const [step, setStep] = useState<Step>("edit");
  const [problem, setProblem] = useState<string>();
  const enabled = reportsEnabled();

  const draft: ReportDraft = { message, email, ...(screenshot && { screenshot }) };
  const close = () => (router.canDismiss() ? router.dismiss() : router.back());

  const pick = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      base64: true,
      quality: 0.8,
      allowsMultipleSelection: false,
      exif: false,
    });
    const asset = result.canceled ? undefined : result.assets[0];
    if (!asset?.base64) return;
    setScreenshot({ uri: asset.uri, base64: asset.base64 });
  };

  const send = () => {
    const reason = draftProblem(draft);
    if (reason) return setProblem(problemText[reason]);
    setProblem(undefined);
    if (!enabled) {
      void Linking.openURL(mailtoLink(message));
      return;
    }
    // captureFeedback returns an ID even when no client would send it.
    if (!reportsEnabled()) return setStep("failed");
    try {
      const feedback = toFeedback(draft);
      // The SDK queues it on the phone and sends it once there's a connection.
      Sentry.captureFeedback(
        { message: feedback.message, ...(feedback.email && { email: feedback.email }) },
        { attachments: [...feedback.attachments] },
      );
      setStep("sent");
    } catch {
      setStep("failed");
    }
  };

  if (step !== "edit") {
    return (
      <>
        <Stack.Screen options={{ unstable_headerRightItems: () => [doneItem(close)] }} />
        <GroupedScroll>
          <Spacer height={10} />
          <Group>
            <Row
              label={step === "sent" ? "Report sent" : "Couldn't send the report"}
              dot={step === "sent" ? "ok" : "warn"}
              labelStyle={styles.semibold}
              sublabel={
                step === "sent"
                  ? "Thank you. If Polso is offline, it sends the report as soon as it's back online."
                  : `Try again, or email ${SUPPORT_EMAIL}.`
              }
            />
          </Group>
          {step === "failed" ? (
            <>
              <Spacer />
              <Group>
                <Row label="Try again" kind="action" onPress={() => setStep("edit")} />
                <Row
                  label="Email instead"
                  kind="action"
                  onPress={() => void Linking.openURL(mailtoLink(message))}
                />
              </Group>
            </>
          ) : null}
        </GroupedScroll>
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={{ unstable_headerLeftItems: () => [cancelItem(close)] }} />
      <GroupedScroll keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        <SectionHeader title="What went wrong?" />
        <View style={[styles.field, { backgroundColor: colors.card }]}>
          <TextInput
            accessibilityLabel="What went wrong"
            multiline
            autoFocus
            value={message}
            onChangeText={setMessage}
            placeholder="What you did, what you expected, and what happened instead."
            placeholderTextColor={colors.faint}
            style={[styles.message, { color: colors.text }]}
          />
        </View>
        <SectionFooter text="Leave out Health values unless the problem is about them." />
        {/* Without Sentry the report is an email: it comes from their address and can't carry the
            screenshot, so neither is asked for here. */}
        {enabled ? (
          <>
            <SectionHeader title="Email (optional)" />
            <View style={[styles.field, { backgroundColor: colors.card }]}>
              <TextInput
                accessibilityLabel="Email, optional"
                value={email}
                onChangeText={setEmail}
                placeholder="So I can reply"
                placeholderTextColor={colors.faint}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                textContentType="emailAddress"
                style={[styles.line, { color: colors.text }]}
              />
            </View>
            <SectionHeader title="Screenshot (optional)" />
            <Group>
              {screenshot ? (
                <Row
                  label="Screenshot attached"
                  right={
                    <Image
                      source={{ uri: screenshot.uri }}
                      style={styles.thumb}
                      accessibilityIgnoresInvertColors
                    />
                  }
                />
              ) : null}
              {screenshot ? (
                <Row
                  label="Remove screenshot"
                  kind="destructive"
                  onPress={() => setScreenshot(undefined)}
                />
              ) : (
                <Row label="Choose a screenshot…" kind="action" onPress={() => void pick()} />
              )}
            </Group>
            <SectionFooter
              tone="warn"
              text="A screenshot can show your Health data. Check what it shows before you attach it."
            />
          </>
        ) : null}
        {problem ? <SectionFooter tone="warn" text={problem} /> : null}
        <Spacer height={18} />
        <Button label={enabled ? "Send report" : "Email report"} onPress={send} />
        <SectionFooter
          text={
            enabled
              ? "Goes to Polso's developer through Sentry, with the app's version, your iPhone model and iOS version. No Health data is added. The privacy policy at polso.timweb.app/privacy has the details."
              : `Opens an email to ${SUPPORT_EMAIL} with what you wrote. If you attach a screenshot there, check what Health data it shows.`
          }
        />
      </GroupedScroll>
    </>
  );
}

const styles = StyleSheet.create({
  field: { marginHorizontal: 16, borderRadius: 12, paddingHorizontal: 14 },
  message: { minHeight: 132, fontSize: 17, paddingVertical: 12, textAlignVertical: "top" },
  line: { fontSize: 17, paddingVertical: 12 },
  thumb: { width: 36, height: 64, borderRadius: 6 },
  semibold: { fontWeight: "600" },
});

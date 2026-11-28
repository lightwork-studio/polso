/** The part of React Native's AppState this needs, so it can be tested without a phone. */
export interface AppStateLike {
  readonly currentState: string | null | undefined;
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void };
}

/**
 * Runs `start` once Polso is in front: now if it is, else when the person opens it. HealthKit can
 * launch Polso in the background to sync, often with the phone locked, and work meant for the
 * screen then fails and stays failed until Polso restarts. Returns a cancel.
 */
export function whenActive(appState: AppStateLike, start: () => void): () => void {
  if (appState.currentState === "active") {
    start();
    return () => undefined;
  }
  const subscription = appState.addEventListener("change", (state) => {
    if (state !== "active") return;
    subscription.remove();
    start();
  });
  return () => subscription.remove();
}

import { describe, expect, it, vi } from "vitest";
import { type AppStateLike, whenActive } from "../src/ui/active";

function appState(current: string) {
  let listener: ((state: string) => void) | undefined;
  const remove = vi.fn(() => {
    listener = undefined;
  });
  const state: AppStateLike & { change(to: string): void; remove: typeof remove } = {
    currentState: current,
    addEventListener: (_type, l) => {
      listener = l;
      return { remove };
    },
    change: (to) => listener?.(to),
    remove,
  };
  return state;
}

describe("whenActive", () => {
  it("starts at once when Polso is in front", () => {
    const start = vi.fn();
    whenActive(appState("active"), start);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("waits through a background launch until the person opens Polso, then starts once", () => {
    const state = appState("background");
    const start = vi.fn();
    whenActive(state, start);
    state.change("background");
    state.change("inactive");
    expect(start).not.toHaveBeenCalled();
    state.change("active");
    state.change("active");
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when cancelled", () => {
    const state = appState("background");
    const start = vi.fn();
    whenActive(state, start)();
    state.change("active");
    expect(start).not.toHaveBeenCalled();
  });
});

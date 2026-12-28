import { useSyncExternalStore } from "react";
import { Button, type Theme } from "./parts";

type Talk = { start(mode: "voice"): void; busy(): boolean };
type Realm = {
  __paseoPluginDoors?: Record<string, Talk | undefined>;
  addEventListener?(event: string, fn: () => void): void;
  removeEventListener?(event: string, fn: () => void): void;
};

const realm = globalThis as Realm;
function subscribe(refresh: () => void) {
  realm.addEventListener?.("codex-talk-change", refresh);
  return () => realm.removeEventListener?.("codex-talk-change", refresh);
}

// The optional voice plugin may load after this screen or reload during a review.
export function TalkButton({ theme, hostId }: { theme: Theme; hostId: string }) {
  const talk = useSyncExternalStore(subscribe, () => {
    const entry = realm.__paseoPluginDoors?.["codex-talk:" + hostId];
    return entry && !entry.busy() ? entry : null;
  });
  return talk ? <Button theme={theme} icon="Mic" label="声で話す" onPress={() => talk.start("voice")} /> : null;
}

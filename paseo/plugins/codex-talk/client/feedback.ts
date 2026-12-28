import type { Frame } from "../shared/context";
import { sourceKey, type Source } from "./review-diff";
import type { FileJump } from "./review-move";

export type Feedback = {
  text: string;
  lastReply: string;
  review?: string;
  ask?: string;
  line?: string;
  chats(query: string): Promise<{ id: string; title: string }[]>;
  submit(destination: "chat" | "review" | "line", text: string, target: string): Promise<string>;
};

// Bind review actions to the exact PR and revision displayed when the editor
// opened. The preview never follows later pointer motion or navigation.
export function feedbackTarget(source: Source | undefined, frame: Frame | null, current: () => Source | undefined,
  draft: (file: FileJump) => Promise<string>) {
  if (!source) return {};
  const { ref, headSha } = source;
  const key = sourceKey(source);
  const review = ref.owner + "/" + ref.repo + " PR " + ref.number;
  const path = frame?.path;
  const line = frame?.line;
  const old = !!frame?.old;
  const valid = !!(frame?.kind === "pr" && frame.number === ref.number && path && line && frame.pointed &&
    source.files.some(f => f.path === path && f.hasPatch && !f.generated));
  const label = valid ? path + (old ? " 変更前 " : " ") + line + " 行目" : undefined;
  const ask = source.ask?.label;
  return {
    review, ask, line: label,
    async deliver(destination: "line" | "review", text: string) {
      const active = current();
      if (!active || sourceKey(active) !== key) throw new Error("元の PR に戻るか、改善点を開き直してください");
      if (destination === "review" && ask && active.ask?.label === ask) {
        await active.ask.send(text);
        return "PR のエージェントに送りました";
      }
      if (destination === "line" && valid && path && line) {
        const result = await draft({ path, line, headSha, draft: { old, text } });
        if (!result.startsWith("行コメント欄に転記")) throw new Error(result);
        return result;
      }
      throw new Error("送信先の状態が変わりました。改善点を開き直してください");
    },
  };
}

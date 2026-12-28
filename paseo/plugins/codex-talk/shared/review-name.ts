// Keep this deterministic on both sides. Labels are hints, never file keys.
const common = new Map([
  ["readme", "リードミー"], ["package.json", "パッケージ設定"], ["tsconfig.json", "型チェック設定"],
  ["client", "クライアント"], ["server", "サーバー"], ["app", "アプリ本体"], ["main", "メイン処理"],
  ["controller", "コントローラー"], ["service", "サービス"], ["repository", "リポジトリ"],
  ["router", "ルーター"], ["schema", "スキーマ"], ["validator", "バリデーター"],
  ["config", "設定ファイル"], ["settings", "設定ファイル"], ["types", "型定義"], ["index", "インデックス"],
]);

export function reviewName(path: string) {
  const file = path.split("/").at(-1)!;
  const stem = file.replace(/\.[^.]+$/, "");
  const base = stem.replace(/(?:\.test|\.spec|_test)$/, "");
  const words = base.split(/[-_.]|(?=[A-Z][a-z])/).filter(Boolean);
  const name = common.get(file.toLowerCase()) ?? common.get(base.toLowerCase()) ??
    (base.length <= 24 ? base : words.slice(-2).join(" "));
  if (!name || name.length > 24 || !/^[\p{L}\p{N} _.-]+$/u.test(name)) return;
  return name + (base !== stem ? "のテスト" : "");
}

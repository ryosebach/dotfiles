## インストール

```
bash -c "$(curl -sL https://raw.githubusercontent.com/ryosebach/dotfiles/refs/heads/main/etc/install)" [-s init]
```

![setup.gif](https://github.com/ryosebach/dotfiles/blob/images/setup.gif?raw=true)

## Paseo

Paseo を入れてデーモンを起動した状態で `make paseo` を実行すると、プラグイン機能を有効にし、`paseo/plugins/` のプラグインを導入します。
同じパスから導入済みのプラグインは飛ばすので、何度実行しても構いません。
実行時に npm のパッケージを読むプラグイン（`package.json` に `dependencies` があるもの）は、`node_modules` がなければ先に `npm install --ignore-scripts --omit=dev` します。
`jq` と、依存のあるプラグインには `npm` が必要です。
環境変数 `PASEO_HOME` を設定すると、そのホームのデーモンが対象になります。

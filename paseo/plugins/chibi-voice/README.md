# chibi-voice

エージェントのチャットに「読み上げる文章と再生ボタン」の行を出す Paseo プラグイン。
再生ボタンを押すと、押した端末で [chibi-tts](https://github.com/simulacra-inc/chibi-runtime) の声が文章を読み上げる。
条件がそろえば、daemon の Mac が自動でも鳴らす。

## 使い方

| 入口 | 動き |
|---|---|
| `/chibi-voice 文章` | 入力欄で打つと、そのチャットに行を出す。エージェントには何も送らない。文章を省くと試しの 1 文を出す。 |
| `read_aloud` ツール | エージェントが `text` を渡すと、そのエージェントのチャットに行を出す。行はそのターンが終わったとき（エージェントの最後の返事の後）に出す。返事より前の行は、ターンが終わると Paseo が道具の呼び出しとまとめて畳んでしまうため。自動再生の音は、呼ばれたときにすぐ鳴る。設定の「read_aloud を渡すフォルダ」か、その下で動くエージェントだけに渡す（既定はなし）。 |
| Settings → Plugins → 読み上げ | 声（既定は mio）と試し聞き、話す速さ（0.9〜1.3、既定 1.0）、ツールを渡すフォルダ、自動再生の条件、家の登録、会議とみなすアプリ、終わるまで待つアプリ。 |

ツールの説明には、耳で聞く原稿の書き方を入れてある。日付は「12月21日」の形（「12/21」は「にじゅういちにん」と読まれる）、記号や番号や URL は入れない（「#」は「ンヤー」と読まれる）、読みが二通りある漢字はかなで書く（「通って」は「かよって」と読まれる）、2〜4 文で短く。

## 声

内蔵の声は mio。chibi-tts にはもう 1 つ yamato があるが、選択肢には出さない。
プラグインのフォルダの `models/voices/` に chibi-tts の声のファイル（`.gguf`、int4 で約 3 MB）を置くと、そのファイルの声も設定の「声」に出る。
chibi-tts の `add-voice` で自分で作った声も、ほかの人が作って配っている声も使える。

フォルダは、設定の画面を開いたときと、mio のほかの声で読むときに見直す。ファイルを足すだけなら、プラグインを読み込み直さなくてよい。同じ名前のファイルを入れ替えたときは読み込み直す。
選んだ声のファイルがなくなると、ログに残して mio で読む。読み込めないファイルは、ログに残して一覧から外す。

`models/` は Git に入れない。声の利用条件は配布元ごとに違うので、置く前に確かめる。

## 設定と個人の値

フォルダ、アプリ、家のルーターのように、使う人の Mac に依存する値は、コードではなくプラグインの設定に置く。
設定は daemon の `$PASEO_HOME/plugin-settings/chibi-voice/voice.json` に保存され、このリポジトリには入らない。
サーバー側は読むたびにこのファイルを読み直すので、変えた値は次に読むときから効く。
`paseo plugin remove chibi-voice` をすると、この設定は消える。

## 自動再生（daemon の Mac）

`read_aloud` や `/chibi-voice` で行を出したとき、条件がそろえば daemon の Mac が afplay で鳴らす。
行には「この Mac で自動で再生しました（出力先）」か「自動では鳴らしませんでした：理由」が出る。
再生ボタンはいつでも使える。

| 条件 | 見方 |
|---|---|
| 出力先 | 既定の出力先が Bluetooth なら鳴らす。 |
| 家 | 「Bluetooth のイヤホンのときか、家にいるとき」なら、家として登録したルーターにつながっているときも鳴らす。Wi-Fi の名前は macOS が隠すので、既定のゲートウェイの MAC アドレスのハッシュで見分ける。設定の「いまの場所を登録」で登録する。 |
| 会議中 | 会議とみなすアプリがマイクを使っているあいだは鳴らさない。既定は Chrome、Zoom、Slack、Teams、FaceTime で、会議に使うブラウザは設定で足す。Google Meet はミュート中もマイクを持ち続け、退出すると数秒で手放す。 |
| 音声入力中 | 終わるまで待つアプリがマイクを使っているあいだは、終わるのを待ってから鳴らす（1 分まで）。既定はなしで、使っている音声入力アプリのバンドル ID を設定で足す。 |
| そのほか | どちらの一覧にもないアプリ（雑談の通話など）がマイクを使っていても、気にせず鳴らす。 |

出力先とマイクを使っているアプリは、`server/native/audio-state.swift` が CoreAudio から読む。
マイクを使っているアプリは、macOS 14.2 からのプロセス一覧（`kAudioHardwarePropertyProcessObjectList`）で分かる。権限は要らず、音は録らない。
このプログラムは、最初に使うときに `xcrun swiftc` で `bin/` にコンパイルする（Command Line Tools が要る）。

## 仕組み

1. 行を出す：daemon 側が `paseo.agents.ref(agentId).timeline.append()` で、種類 `speech` の行をチャットに足す。データは `{ text, autoplay? }` だけで、同じ `id` で足し直すと置き換わる。行の追加はプラグインの daemon 側にしか許されていない。
2. 描く：アプリ側の `addTimelineRenderer` が、文章と再生ボタンを描く。
3. 押して鳴らす：再生ボタンの `onPress` が RPC `speech.synthesize` を呼ぶ。daemon 側が chibi-tts で 16 bit PCM の WAV を作って base64 で返し、アプリ側が `playAudio()` で、押した端末で鳴らす。

chibi-runtime は daemon 側のバンドルに入れない。Paseo は daemon 側のコードを esbuild で CommonJS にまとめて eval するので、chibi-runtime が `.wasm` を探す `import.meta.url` が空になるためだ。
代わりに、daemon の `config.json` にあるこのプラグインのフォルダを調べ、`node_modules/chibi-runtime/js/tts.mjs` を実行時に読み込む。

モデル（chibi-tts int4、chibi-yomi int4、words.tsv。合わせて約 10 MB）は `models/` に Hugging Face と同じ並びで置き、`load` の `base` に file: URL で渡す。
無いか壊れているときだけ chibi-runtime の `fetchModel` で取り直し、カタログの大きさと SHA-256 で照合する。
chibi-tts は daemon 側のプロセスで一度だけ読み込んで使い回す。
`models/voices/` のファイルも、最初に使うときに 1 回だけ読み込む。文章の読みを決める chibi-yomi は、内蔵の声と共有する。

## 準備

プラグインのフォルダで依存を入れてから、Paseo に入れる。`make paseo` は、依存のあるプラグインにこれを自動で行う。

```bash
npm install --ignore-scripts
npm run typecheck
paseo plugin install "$(pwd)"
paseo plugin logs chibi-voice   # 「chibi-tts loaded」が出れば読み込めている
```

アプリ側のコードは端末ごとに許可が要る。新しく入れると、各端末のアプリが「Allow plugin in this app?」と聞く。
閉じるか「Don't allow」を選ぶと、その端末では `blocked` になり、行は描かれず、`/chibi-voice` はふつうの文としてエージェントに送られる。あとから設定 → Plugins の「Allow on this device」で許可できる。

ツールは `agent.open.before` フックで渡す。このフックを持つプラグインを入れる、止める、読み込み直すと、Paseo は開いているセッションごとにフックを呼び直し、渡すツールが変わったエージェントだけが次の指示の前に開き直す。

## 上限

- 文章は 1,000 文字まで。行のデータの上限（64 KB）よりずっと小さい。
- 8 秒の音声で WAV が約 370 KB、base64 で約 500 KB。Paseo の RPC の上限（ローカル 100 MB、リレー経由 32 MB）には収まる。
- `playAudio` には止める手段がない。再生が終わるまでボタンは押せない。
- エージェントが動いている最中に届いたハートビートは捨てられる（getpaseo/paseo#7531）。そのハートビートの回の `read_aloud` は呼ばれない。同じ dotfiles の heartbeat-redeliver プラグインを入れておけば、作業が終わったときに届け直される。
- ターンが終わる前にプラグインが止まると、預けていた行はその時点で出す。ターンが 10 分たっても終わらないときも、行はその時点で出す（この場合は畳まれる）。

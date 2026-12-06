# Spotify Intro Quiz FM

Spotifyのプレイリストからランダムに曲を選び、Web Playback SDKでイントロだけ再生する自分用イントロクイズアプリです。音源のダウンロードや保存は行わず、Spotify上の再生制御だけで動きます。

深夜ラジオ、音ゲー、Spotify風の雰囲気で、ローカル起動でも配信画面に載せやすいUIにしています。

## 必要なもの

- Spotify Premiumアカウント
- Spotify Developer Dashboardで作成したアプリ
- Node.js 20以上

## Spotify Developer Dashboardの設定

1. [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)でアプリを作成します。
2. 作成したアプリのClient IDを控えます。
3. アプリ設定のRedirect URIsに次を追加します。

```text
http://127.0.0.1:3000
```

4. Web API / Web Playback SDKを使うため、ログイン時に以下のスコープを要求します。

```text
streaming
user-read-email
user-read-private
user-read-playback-state
user-modify-playback-state
playlist-read-private
playlist-read-collaborative
```

このMVPはAuthorization Code with PKCEを使うため、Client Secretは使いません。

すでにログイン済みの状態でスコープを変更した場合は、アプリ上でログアウトしてからもう一度Spotifyログインしてください。古いトークンには `playlist-read-private` や `playlist-read-collaborative` が含まれていない場合があります。

## 環境変数

`.env.example`を参考に、`.env.local`を作成します。

```env
NEXT_PUBLIC_SPOTIFY_CLIENT_ID=your_spotify_client_id
NEXT_PUBLIC_SPOTIFY_REDIRECT_URI=http://127.0.0.1:3000
```

`NEXT_PUBLIC_SPOTIFY_REDIRECT_URI`はDashboardに登録したRedirect URIと完全一致させてください。

## 起動方法

```bash
npm install
npm run dev
```

ブラウザで次を開きます。

```text
http://127.0.0.1:3000
```

## GitHub Pagesへの公開

1. GitHubにリポジトリを作り、このフォルダのファイルをアップロードします。`.env.local` や `node_modules` は含めません。
2. リポジトリの Settings → Pages → Build and deployment → Source を `GitHub Actions` にします。
3. Settings → Secrets and variables → Actions → Variables に `SPOTIFY_CLIENT_ID` と `SPOTIFY_REDIRECT_URI` を追加します。Client IDはSpotify Dashboardの値、Redirect URIは公開URLです。
4. Spotify Dashboardのアプリ設定の Redirect URIs にも、公開URLを末尾の `/` を含めて完全一致で追加します。例えば `https://beatvov-hub.github.io/spotify-intro-quiz/` です。
5. Actions の `Deploy to GitHub Pages` を実行します。Variablesを設定する前に失敗した場合も、設定後に再実行できます。

Client IDはブラウザに公開される値です。Client Secretは使わず、GitHubに登録しないでください。Spotifyアプリが開発モードの場合、利用するアカウントがDashboardのユーザー管理に登録されている必要があります。

## 使い方

1. 「Spotifyでログイン」を押します。
2. プレイリストURLまたはプレイリストIDを入力します。
3. 「読込」を押します。
4. イントロ秒数を `1s / 3s / 5s / 10s` から選びます。
5. 「Play Intro」を押すと、ランダムな1曲の冒頭だけが再生されます。
6. 4択から曲名を選ぶと、正解・アーティスト名・ジャケット画像が表示されます。
7. 「Next Question」で次のランダム問題に進みます。

## 主な機能

プレイリストURLまたはIDと保存名を入力して「保存」を押すと、保存済み一覧から再び読み込めます。同じプレイリストを保存すると名前が更新されます。保存先は使用中のブラウザ内のため、別のブラウザや端末には共有されず、ブラウザのデータを消去すると失われます。

- Spotify OAuthログイン
- SpotifyプレイリストURL / IDの自動判定
- `/v1/playlists/{playlist_id}/items?market=JP` による曲取得
- `track` が `null` の項目や `episode` の除外
- 正解1曲 + 同じプレイリスト内の他3曲による4択生成
- なるべく同じ曲を連続出題しない出題管理
- 1秒 / 3秒 / 5秒 / 10秒のイントロ秒数選択
- 正解数、連続正解数、平均回答秒数、難易度表示
- 回答前ジャケットぼかし、波形アニメーション、判定演出
- 403エラー時の原因と対処表示
- リセットボタン

## 注意点

- Web Playback SDKの再生にはSpotify Premiumが必要です。
- ブラウザ上でSpotify Connectデバイスを作るため、初回再生時にブラウザの音声再生許可やユーザー操作が必要になる場合があります。
- プレイリスト内に再生不可の曲が含まれる場合、それらは除外します。
- プレイリスト取得は `/v1/playlists/{playlist_id}/items?market=JP` を使います。`track` が `null` の項目や `episode` は曲一覧から除外します。
- Spotifyの仕様上、Web APIで再生を転送してからSDKデバイスで再生します。
- 403 Forbiddenが出る場合は、Spotify Developer DashboardのUsersに自分のSpotifyアカウントが追加されているか、Premiumか、プレイリスト権限とスコープが正しいかを確認してください。
- iOSなど一部環境では自動再生に制限があります。まずはデスクトップ版Chrome / Edge / Firefoxでの確認がおすすめです。

## 参考にした公式ドキュメント

- [Authorization Code with PKCE Flow](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow)
- [Web Playback SDK](https://developer.spotify.com/documentation/web-playback-sdk)
- [Getting Started with Web Playback SDK](https://developer.spotify.com/documentation/web-playback-sdk/tutorials/getting-started)
- [Get Playlist Items](https://developer.spotify.com/documentation/web-api/reference/get-playlists-items)

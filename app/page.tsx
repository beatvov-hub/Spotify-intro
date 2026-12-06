"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type SpotifyImage = {
  url: string;
  width: number | null;
  height: number | null;
};

type SpotifyTrack = {
  id: string;
  uri: string;
  name: string;
  type: "track";
  is_local?: boolean;
  artists: { name: string }[];
  album?: {
    name: string;
    images: SpotifyImage[];
  };
  is_playable?: boolean;
};

type PlaylistTrackItem = {
  track:
    | SpotifyTrack
    | {
        id?: string;
        type?: "episode";
      }
    | null;
  item?:
    | SpotifyTrack
    | {
        id?: string;
        type?: "episode";
      }
    | null;
};

type PlaylistResponse = {
  items: PlaylistTrackItem[];
  next: string | null;
};

type SpotifyMe = {
  id: string;
  display_name?: string;
};

type PlaylistMeta = {
  id: string;
  name: string;
  owner: {
    id: string;
    display_name?: string;
  };
};

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
};

type StoredToken = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
};

type QuizRound = {
  answer: SpotifyTrack;
  choices: SpotifyTrack[];
};

type AnswerMode = "choice" | "text";

function normalizeAnswer(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("ja-JP");
}

type ScoreState = {
  correct: number;
  total: number;
  streak: number;
  bestStreak: number;
  totalAnswerMs: number;
};

type AppError = {
  title: string;
  detail: string;
  url?: string;
  tips: string[];
};

type PlaylistDiagnostics = {
  requestLabel: string;
  totalItems: number;
  accepted: number;
  nullTracks: number;
  episodes: number;
  nonTracks: number;
  unplayable: number;
  localFiles: number;
  missingUri: number;
  missingName: number;
};

type PlaylistDebugInfo = {
  currentUserId: string;
  currentUserName?: string;
  playlistId: string;
  playlistName: string;
  ownerId: string;
  ownerName?: string;
  ownerMatchesCurrentUser: boolean;
  rawItemSample: string;
};

type SavedPlaylist = { id: string; name: string };
const SAVED_PLAYLISTS_KEY = "intro_quiz_saved_playlists";

declare global {
  interface Window {
    Spotify?: {
      Player: new (options: {
        name: string;
        getOAuthToken: (callback: (token: string) => void) => void;
        volume?: number;
      }) => SpotifyPlayer;
    };
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

type SpotifyPlayer = {
  activateElement?: () => Promise<void>;
  pause: () => Promise<void>;
  getCurrentState: () => Promise<{ paused: boolean; position: number; track_window: { current_track: { uri: string } } } | null>;
  addListener: (
    event:
      | "ready"
      | "not_ready"
      | "initialization_error"
      | "authentication_error"
      | "account_error"
      | "playback_error",
    callback: (payload: { device_id?: string; message?: string }) => void
  ) => void;
  connect: () => Promise<boolean>;
  disconnect: () => void;
  setVolume?: (volume: number) => Promise<void>;
};

const TOKEN_KEY = "intro_quiz_spotify_token";
const CODE_VERIFIER_KEY = "intro_quiz_code_verifier";
const STATE_KEY = "intro_quiz_auth_state";
const INTRO_SECONDS = [1, 3, 5, 10] as const;
const SCOPES = [
  "streaming",
  "user-read-email",
  "user-read-private",
  "user-read-playback-state",
  "user-modify-playback-state",
  "playlist-read-private",
  "playlist-read-collaborative"
].join(" ");

const initialScore: ScoreState = {
  correct: 0,
  total: 0,
  streak: 0,
  bestStreak: 0,
  totalAnswerMs: 0
};

function randomString(length: number) {
  const possible =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const values = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(values, (value) => possible[value % possible.length]).join(
    ""
  );
}

function base64UrlEncode(buffer: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function createCodeChallenge(verifier: string) {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(digest);
}

function getClientId() {
  return process.env.NEXT_PUBLIC_SPOTIFY_CLIENT_ID ?? "";
}

function getRedirectUri() {
  if (process.env.NEXT_PUBLIC_SPOTIFY_REDIRECT_URI) {
    return process.env.NEXT_PUBLIC_SPOTIFY_REDIRECT_URI;
  }

  if (typeof window !== "undefined") {
    return window.location.origin;
  }

  return "";
}

function formatSeconds(ms: number) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function difficultyLabel(seconds: number) {
  if (seconds === 1) return "INSANE";
  if (seconds === 3) return "HARD";
  if (seconds === 5) return "NORMAL";
  return "EASY";
}

async function spotifyFetch<T>(
  pathOrUrl: string,
  token: string,
  init?: RequestInit
): Promise<T> {
  const url = pathOrUrl.startsWith("https://")
    ? pathOrUrl
    : `https://api.spotify.com/v1${pathOrUrl}`;
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Content-Type", "application/json");

  const response = await fetch(url, {
    ...init,
    headers
  });

  if (!response.ok) {
    const message = await response.text();
    console.error("Spotify API request failed", {
      status: response.status,
      url,
      body: message
    });
    throw new Error(
      `Spotify API error: ${response.status}\nURL: ${url}\n${message}`
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}

function loadStoredToken(): StoredToken | null {
  const raw = window.localStorage.getItem(TOKEN_KEY);
  if (!raw) return null;

  try {
    return JSON.parse(raw) as StoredToken;
  } catch {
    window.localStorage.removeItem(TOKEN_KEY);
    return null;
  }
}

function saveToken(token: TokenResponse) {
  const previous = loadStoredToken();
  const stored: StoredToken = {
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? previous?.refreshToken,
    expiresAt: Date.now() + token.expires_in * 1000 - 60_000
  };
  window.localStorage.setItem(TOKEN_KEY, JSON.stringify(stored));
  return stored;
}

async function exchangeCodeForToken(code: string) {
  const verifier = window.localStorage.getItem(CODE_VERIFIER_KEY);
  if (!verifier) {
    throw new Error("OAuth verifierが見つかりません。もう一度ログインしてください。");
  }

  const body = new URLSearchParams({
    client_id: getClientId(),
    grant_type: "authorization_code",
    code,
    redirect_uri: getRedirectUri(),
    code_verifier: verifier
  });

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });

  if (!response.ok) {
    throw new Error(`トークン取得に失敗しました: ${response.status}`);
  }

  return saveToken((await response.json()) as TokenResponse);
}

async function refreshAccessToken(refreshToken: string) {
  const body = new URLSearchParams({
    client_id: getClientId(),
    grant_type: "refresh_token",
    refresh_token: refreshToken
  });

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });

  if (!response.ok) {
    throw new Error(`トークン更新に失敗しました: ${response.status}`);
  }

  return saveToken((await response.json()) as TokenResponse);
}

function extractPlaylistId(input: string) {
  const trimmed = input.trim();
  if (!trimmed) return "";

  const urlMatch = trimmed.match(/playlist\/([A-Za-z0-9]+)/);
  if (urlMatch?.[1]) return urlMatch[1];

  const uriMatch = trimmed.match(/spotify:playlist:([A-Za-z0-9]+)/);
  if (uriMatch?.[1]) return uriMatch[1];

  return trimmed.replace(/[?#].*$/, "");
}

function shuffle<T>(items: T[]) {
  return [...items].sort(() => Math.random() - 0.5);
}

function isPlayableTrack(
  track: PlaylistTrackItem["track"]
): track is SpotifyTrack {
  return Boolean(
    track?.id &&
      track.type === "track" &&
      track.uri &&
      track.name &&
      track.artists?.length &&
      !track.is_local &&
      track.is_playable !== false
  );
}

function createEmptyDiagnostics(requestLabel: string): PlaylistDiagnostics {
  return {
    requestLabel,
    totalItems: 0,
    accepted: 0,
    nullTracks: 0,
    episodes: 0,
    nonTracks: 0,
    unplayable: 0,
    localFiles: 0,
    missingUri: 0,
    missingName: 0
  };
}

function addTrackDiagnostics(
  diagnostics: PlaylistDiagnostics,
  track: PlaylistTrackItem["track"]
) {
  diagnostics.totalItems += 1;

  if (!track) {
    diagnostics.nullTracks += 1;
    return;
  }

  if (track.type === "episode") {
    diagnostics.episodes += 1;
    return;
  }

  if (track.type !== "track") {
    diagnostics.nonTracks += 1;
    return;
  }

  if (!track.uri) diagnostics.missingUri += 1;
  if (!track.name) diagnostics.missingName += 1;
  if (track.is_local) diagnostics.localFiles += 1;
  if (track.is_playable === false) diagnostics.unplayable += 1;
  if (isPlayableTrack(track)) diagnostics.accepted += 1;
}

function getPlaylistTrack(item: PlaylistTrackItem) {
  return item.track ?? item.item ?? null;
}

function pickRound(
  tracks: SpotifyTrack[],
  usedTrackIds: string[]
): { round: QuizRound; usedTrackIds: string[] } {
  const unusedTracks = tracks.filter((track) => !usedTrackIds.includes(track.id));
  const answerPool = unusedTracks.length ? unusedTracks : tracks;
  const answer = answerPool[Math.floor(Math.random() * answerPool.length)];
  const distractors = shuffle(tracks.filter((track) => track.id !== answer.id))
    .slice(0, 3);

  return {
    round: {
      answer,
      choices: shuffle([answer, ...distractors])
    },
    usedTrackIds: unusedTracks.length ? [...usedTrackIds, answer.id] : [answer.id]
  };
}

function playlistItemsUrl(playlistId: string, market: "JP" | "from_token" | "none") {
  const params = new URLSearchParams({
    limit: "100",
    additional_types: "track"
  });

  if (market !== "none") {
    params.set("market", market);
  }

  return `/playlists/${playlistId}/items?${params.toString()}`;
}

async function loadPlaylistTracks(
  playlistId: string,
  accessToken: string,
  market: "JP" | "from_token" | "none"
) {
  const allTracks: SpotifyTrack[] = [];
  const diagnostics = createEmptyDiagnostics(
    market === "none" ? "marketなし" : `market=${market}`
  );
  let url = playlistItemsUrl(playlistId, market);
  let rawItemSample = "";

  while (url) {
    const page = await spotifyFetch<PlaylistResponse>(url, accessToken);
    if (!rawItemSample && page.items.length > 0) {
      rawItemSample = JSON.stringify(page.items[0], null, 2);
      console.log(
        `[Spotify playlist debug] ${diagnostics.requestLabel} items[0]`,
        rawItemSample
      );
    }
    for (const item of page.items) {
      const track = getPlaylistTrack(item);
      addTrackDiagnostics(diagnostics, track);
      if (isPlayableTrack(track)) {
        allTracks.push(track);
      }
    }
    url = page.next ?? "";
  }

  return {
    tracks: Array.from(new Map(allTracks.map((track) => [track.id, track])).values()),
    diagnostics,
    rawItemSample
  };
}

function diagnosticsText(diagnostics: PlaylistDiagnostics[]) {
  return diagnostics
    .map(
      (item) =>
        `${item.requestLabel}: 全${item.totalItems}件 / 曲として採用${item.accepted}件 / null ${item.nullTracks}件 / episode ${item.episodes}件 / 再生不可 ${item.unplayable}件 / ローカルファイル ${item.localFiles}件 / URIなし ${item.missingUri}件 / 曲名なし ${item.missingName}件`
    )
    .join("\n");
}

function createAppError(error: unknown): AppError {
  const message = error instanceof Error ? error.message : String(error);
  const statusMatch = message.match(/Spotify API error: (\d+)/);
  const urlMatch = message.match(/URL: (https?:\/\/[^\n]+)/);
  const status = statusMatch?.[1];

  if (status === "403") {
    return {
      title: "Spotifyがアクセスを拒否しました",
      detail: message,
      url: urlMatch?.[1],
      tips: [
        "Spotify Developer DashboardのUsersに、自分のSpotifyアカウントを追加してください。",
        "Web Playback SDKはSpotify Premiumアカウントが必要です。",
        "非公開または共同プレイリストの場合、playlist-read-private / playlist-read-collaborative を含めて再ログインしてください。",
        "DashboardのRedirect URIと .env.local の値が完全一致しているか確認してください。"
      ]
    };
  }

  if (status === "401") {
    return {
      title: "Spotifyログインの有効期限が切れています",
      detail: message,
      url: urlMatch?.[1],
      tips: ["ログアウトしてから、もう一度Spotifyログインしてください。"]
    };
  }

  return {
    title: "処理に失敗しました",
    detail: message,
    url: urlMatch?.[1],
    tips: [
      "プレイリストURLまたはIDが正しいか確認してください。",
      "ブラウザのコンソールにも失敗したSpotify APIリクエストを出しています。"
    ]
  };
}

function isSpotifyStatus(error: unknown, status: number) {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(`Spotify API error: ${status}`);
}

function isDeviceNotFoundError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    isSpotifyStatus(error, 404) &&
    /device|active device|not found/i.test(message)
  );
}

export default function Home() {
  const [token, setToken] = useState<StoredToken | null>(null);
  const [playlistInput, setPlaylistInput] = useState("");
  const [savedPlaylists, setSavedPlaylists] = useState<SavedPlaylist[]>([]);
  const [savedName, setSavedName] = useState("");
  const [playlistName, setPlaylistName] = useState("");
  const [loadedPlaylistId, setLoadedPlaylistId] = useState("");
  const [tracks, setTracks] = useState<SpotifyTrack[]>([]);
  const [round, setRound] = useState<QuizRound | null>(null);
  const [usedTrackIds, setUsedTrackIds] = useState<string[]>([]);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [answerMode, setAnswerMode] = useState<AnswerMode>("choice");
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [sdkReady, setSdkReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isPlaybackBusy, setIsPlaybackBusy] = useState(false);
  const [isNextLoading, setIsNextLoading] = useState(false);
  const [isAnswering, setIsAnswering] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [canAnswer, setCanAnswer] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [introSeconds, setIntroSeconds] = useState<number>(3);
  const introSecondsRef = useRef(3);
  const [volume, setVolume] = useState(30);
  const [status, setStatus] = useState("Spotifyにログインしてください。");
  const [appError, setAppError] = useState<AppError | null>(null);
  const [playlistDebugInfo, setPlaylistDebugInfo] =
    useState<PlaylistDebugInfo | null>(null);
  const [score, setScore] = useState<ScoreState>(initialScore);
  const [flash, setFlash] = useState<"correct" | "miss" | null>(null);
  const playerRef = useRef<SpotifyPlayer | null>(null);
  const stopTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const playStartedAtRef = useRef<number | null>(null);
  const playbackSessionRef = useRef(0);
  const playlistLoadingRef = useRef(false);
  const playbackBusyRef = useRef(false);
  const nextLoadingRef = useRef(false);
  const answeringRef = useRef(false);
  const playlistRequestRef = useRef(0);
  const pausePromiseRef = useRef<Promise<void>>(Promise.resolve());
  const volumeRef = useRef(30);
  const chimeContextRef = useRef<AudioContext | null>(null);

  const changeIntroSeconds = useCallback((seconds: number) => {
    introSecondsRef.current = seconds;
    setIntroSeconds(seconds);
    setStatus(isPlaying
      ? `イントロを${seconds}秒に変更しました。`
      : `次のイントロを${seconds}秒で再生します。`);
  }, [isPlaying]);

  const playAnswerChime = useCallback((correctAnswer: boolean) => {
    try {
      const context = chimeContextRef.current ?? new AudioContext();
      chimeContextRef.current = context;
      if (context.state === "suspended") void context.resume().catch(() => undefined);
      const start = context.currentTime + 0.02;
      const notes = correctAnswer ? [659.25, 880, 1318.51] : [392, 293.66];
      notes.forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const onset = start + index * 0.12;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0, onset);
        gain.gain.linearRampToValueAtTime(Math.max(0.0001, 0.23 * volumeRef.current / 100), onset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, onset + 0.4);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(onset);
        oscillator.stop(onset + 0.42);
      });
    } catch (error) {
      console.warn("回答音を再生できませんでした", error);
    }
  }, []);

  useEffect(() => {
    try {
      const stored = localStorage.getItem("intro_quiz_volume");
      if (stored !== null && Number.isFinite(Number(stored))) {
        const value = Math.max(0, Math.min(100, Number(stored)));
        volumeRef.current = value;
        setVolume(value);
        void playerRef.current?.setVolume?.(value / 100).catch(() => undefined);
      }
    } catch {
      // Volume remains available for this session if storage is unavailable.
    }
  }, []);

  const changeVolume = useCallback((value: number) => {
    const next = Math.max(0, Math.min(100, value));
    volumeRef.current = next;
    setVolume(next);
    try { localStorage.setItem("intro_quiz_volume", String(next)); } catch {}
    void playerRef.current?.setVolume?.(next / 100).catch((error) => {
      console.warn("音量を変更できませんでした", error);
    });
  }, []);

  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(SAVED_PLAYLISTS_KEY) ?? "[]");
      if (Array.isArray(saved)) setSavedPlaylists(saved.filter((item): item is SavedPlaylist =>
        item && typeof item.id === "string" && typeof item.name === "string"
      ));
    } catch {
      setStatus("保存済みプレイリストを読み込めませんでした。");
    }
  }, []);

  const savePlaylist = useCallback(() => {
    const id = extractPlaylistId(playlistInput);
    const existing = savedPlaylists.find((entry) => entry.id === id);
    const name = savedName.trim() || existing?.name || (loadedPlaylistId === id ? playlistName : "") || `プレイリスト ${id.slice(-6)}`;
    if (!/^[A-Za-z0-9]+$/.test(id)) {
      setStatus("有効なプレイリストURLまたはIDを入力してください。");
      return;
    }
    const next = [...savedPlaylists.filter((entry) => entry.id !== id), { id, name }];
    try {
      localStorage.setItem(SAVED_PLAYLISTS_KEY, JSON.stringify(next));
      setSavedPlaylists(next);
      setSavedName("");
      setStatus(`「${name}」を保存しました。`);
    } catch {
      setStatus("保存できませんでした。ブラウザの保存設定を確認してください。");
    }
  }, [playlistInput, savedName, savedPlaylists, loadedPlaylistId, playlistName]);

  const removeSavedPlaylist = useCallback((id: string) => {
    const next = savedPlaylists.filter((entry) => entry.id !== id);
    try {
      localStorage.setItem(SAVED_PLAYLISTS_KEY, JSON.stringify(next));
      setSavedPlaylists(next);
    } catch {
      setStatus("削除できませんでした。ブラウザの保存設定を確認してください。");
    }
  }, [savedPlaylists]);

  const accessToken = token?.accessToken ?? "";
  const answered = selectedTrackId !== null;
  const correct = useMemo(() => {
    if (!round || !selectedTrackId) return null;
    return selectedTrackId === round.answer.id;
  }, [round, selectedTrackId]);
  const averageAnswerMs =
    score.total > 0 ? Math.round(score.totalAnswerMs / score.total) : 0;

  const clearPlaybackTimers = useCallback(() => {
    playbackSessionRef.current += 1;
    if (stopTimerRef.current) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (countdownTimerRef.current) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  const ensureFreshToken = useCallback(async () => {
    const stored = loadStoredToken();
    if (!stored) return null;

    if (stored.expiresAt > Date.now()) {
      setToken(stored);
      return stored;
    }

    if (!stored.refreshToken) {
      window.localStorage.removeItem(TOKEN_KEY);
      setToken(null);
      return null;
    }

    const refreshed = await refreshAccessToken(stored.refreshToken);
    setToken(refreshed);
    return refreshed;
  }, []);

  const login = useCallback(async () => {
    setAppError(null);
    const clientId = getClientId();
    if (!clientId) {
      setAppError({
        title: "Client IDが未設定です",
        detail: ".env.localにNEXT_PUBLIC_SPOTIFY_CLIENT_IDを設定してください。",
        tips: ["Spotify Developer Dashboardで作成したアプリのClient IDを使います。"]
      });
      return;
    }

    const verifier = randomString(96);
    const challenge = await createCodeChallenge(verifier);
    const state = randomString(24);
    window.localStorage.setItem(CODE_VERIFIER_KEY, verifier);
    window.localStorage.setItem(STATE_KEY, state);

    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      scope: SCOPES,
      redirect_uri: getRedirectUri(),
      state,
      code_challenge_method: "S256",
      code_challenge: challenge
    });

    window.location.assign(
      `https://accounts.spotify.com/authorize?${params.toString()}`
    );
  }, []);

  const logout = useCallback(() => {
    if (playbackBusyRef.current || nextLoadingRef.current || answeringRef.current || playlistLoadingRef.current) return;
    void playerRef.current?.pause().catch(() => undefined);
    window.localStorage.removeItem(TOKEN_KEY);
    clearPlaybackTimers();
    setToken(null);
    setDeviceId(null);
    setSdkReady(false);
    setTracks([]);
    setRound(null);
    setUsedTrackIds([]);
    setPlaylistName("");
    setLoadedPlaylistId("");
    setPlaylistDebugInfo(null);
    setSelectedTrackId(null);
    setCanAnswer(false);
    setIsPlaybackBusy(false);
    setIsNextLoading(false);
    setIsAnswering(false);
    setIsPlaying(false);
    setCountdown(0);
    setStatus("ログアウトしました。");
    playerRef.current?.disconnect();
    playerRef.current = null;
    playlistLoadingRef.current = false;
    playbackBusyRef.current = false;
    nextLoadingRef.current = false;
    answeringRef.current = false;
  }, [clearPlaybackTimers]);

  const resetGame = useCallback(() => {
    if (playbackBusyRef.current || nextLoadingRef.current || answeringRef.current || playlistLoadingRef.current) return;
    pausePromiseRef.current = playerRef.current?.pause().catch(() => undefined) ?? Promise.resolve();
    clearPlaybackTimers();
    if (tracks.length >= 4) {
      const picked = pickRound(tracks, []);
      setRound(picked.round);
      setUsedTrackIds(picked.usedTrackIds);
    } else {
      setRound(null);
      setUsedTrackIds([]);
    }
    setSelectedTrackId(null);
    setCanAnswer(false);
    setIsPlaybackBusy(false);
    setIsNextLoading(false);
    setIsAnswering(false);
    setScore(initialScore);
    setIsPlaying(false);
    setCountdown(0);
    setFlash(null);
    setStatus(
      tracks.length >= 4
         ? "スコアをリセットしました。現在のプレイリストで再開できます。"
        : "リセットしました。"
    );
  }, [clearPlaybackTimers, tracks]);

  useEffect(() => {
    const initAuth = async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const code = params.get("code");
        const state = params.get("state");
        const storedState = window.localStorage.getItem(STATE_KEY);

        if (code) {
          if (!state || state !== storedState) {
            throw new Error("OAuth stateが一致しません。もう一度ログインしてください。");
          }

          const nextToken = await exchangeCodeForToken(code);
          setToken(nextToken);
          setStatus("ログインしました。Spotifyプレイヤーを準備しています。");
          window.history.replaceState({}, document.title, window.location.pathname);
          window.localStorage.removeItem(CODE_VERIFIER_KEY);
          window.localStorage.removeItem(STATE_KEY);
          return;
        }

        const stored = await ensureFreshToken();
        if (stored) {
          setStatus("ログイン済みです。Spotifyプレイヤーを準備しています。");
        }
      } catch (authError) {
        setAppError(createAppError(authError));
      }
    };

    void initAuth();
  }, [ensureFreshToken]);

  useEffect(() => {
    if (!accessToken || playerRef.current) return;

    const setupPlayer = () => {
      if (!window.Spotify || playerRef.current) return;

      const player = new window.Spotify.Player({
        name: "Intro Quiz Player",
        getOAuthToken: (callback) => {
          void ensureFreshToken().then((fresh) => {
            if (fresh) callback(fresh.accessToken);
          }).catch((error) => setAppError(createAppError(error)));
        },
        volume: volumeRef.current / 100
      });

      player.addListener("ready", ({ device_id }) => {
        if (device_id) {
          setDeviceId(device_id);
          setStatus("プレイヤー準備完了。プレイリストを読み込めます。");
        }
      });

      player.addListener("not_ready", () => {
        setDeviceId(null);
        setStatus("プレイヤーが一時的に利用できません。");
      });

      player.addListener("initialization_error", ({ message }) => {
        setAppError(createAppError(message ?? "SDK初期化エラーです。"));
      });

      player.addListener("authentication_error", ({ message }) => {
        setAppError(createAppError(message ?? "Spotify認証エラーです。"));
      });

      player.addListener("account_error", ({ message }) => {
        setAppError(createAppError(message ?? "Premiumアカウントが必要です。"));
      });

      player.addListener("playback_error", ({ message }) => {
        setAppError(createAppError(message ?? "再生エラーです。"));
      });

      playerRef.current = player;
      void player.connect().then((connected) => {
        setSdkReady(connected);
        if (!connected) {
          setAppError(createAppError("Spotify Web Playback SDKに接続できませんでした。"));
        }
      });
    };

    if (window.Spotify) {
      setupPlayer();
      return;
    }

    window.onSpotifyWebPlaybackSDKReady = setupPlayer;
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://sdk.scdn.co/spotify-player.js"]'
    );

    if (!existingScript) {
      const script = document.createElement("script");
      script.src = "https://sdk.scdn.co/spotify-player.js";
      script.async = true;
      document.body.appendChild(script);
    }
  }, [accessToken, ensureFreshToken]);

  const fetchPlaylist = useCallback(async (input: string = playlistInput) => {
    if (playlistLoadingRef.current || playbackBusyRef.current || nextLoadingRef.current) {
      return;
    }
    playlistLoadingRef.current = true;
    const requestId = playlistRequestRef.current + 1;
    playlistRequestRef.current = requestId;
    setAppError(null);
    setPlaylistDebugInfo(null);
    setLoading(true);
    setCanAnswer(false);
    clearPlaybackTimers();
    const player = playerRef.current;
    if (player && isPlaying) {
      pausePromiseRef.current = pausePromiseRef.current.then(() => player.pause()).catch(() => undefined);
    }
    setIsPlaying(false);
    setCountdown(0);
    setTracks([]);
    setRound(null);
    setPlaylistName("");
    setLoadedPlaylistId("");
    setSelectedTrackId(null);
    setUsedTrackIds([]);
    setScore(initialScore);
    setStatus("プレイリストを読み込んでいます...");

    try {
      const fresh = await ensureFreshToken();
      if (!fresh) {
        throw new Error("Spotifyログインが必要です。");
      }

      const playlistId = extractPlaylistId(input);
      if (!playlistId) {
        throw new Error("プレイリストURLまたはIDを入力してください。");
      }

      const [me, playlistMeta] = await Promise.all([
        spotifyFetch<SpotifyMe>("/me", fresh.accessToken),
        spotifyFetch<PlaylistMeta>(
          `/playlists/${playlistId}?fields=id,name,owner(id,display_name)`,
          fresh.accessToken
        )
      ]);
      console.log("[Spotify playlist debug] /v1/me", me);
      console.log("[Spotify playlist debug] playlist owner", playlistMeta.owner);

      let name = playlistId;
      const attempts: Array<"JP" | "from_token" | "none"> = [
        "JP",
        "from_token",
        "none"
      ];
      const diagnostics: PlaylistDiagnostics[] = [];
      let uniqueTracks: SpotifyTrack[] = [];
      let firstRawItemSample = "";

      for (const market of attempts) {
        const result = await loadPlaylistTracks(
          playlistId,
          fresh.accessToken,
          market
        );
        diagnostics.push(result.diagnostics);
        if (!firstRawItemSample && result.rawItemSample) {
          firstRawItemSample = result.rawItemSample;
        }
        uniqueTracks = result.tracks;
        if (uniqueTracks.length > 0) break;
      }

      setPlaylistDebugInfo({
        currentUserId: me.id,
        currentUserName: me.display_name,
        playlistId: playlistMeta.id,
        playlistName: playlistMeta.name,
        ownerId: playlistMeta.owner.id,
        ownerName: playlistMeta.owner.display_name,
        ownerMatchesCurrentUser: me.id === playlistMeta.owner.id,
        rawItemSample: firstRawItemSample || "items[0] が取得できませんでした。"
      });

      if (uniqueTracks.length === 0) {
        throw new Error(
          `プレイリストからクイズに使える曲を取得できませんでした。\n\n${diagnosticsText(
            diagnostics
          )}`
        );
      }

      if (playlistRequestRef.current !== requestId) {
        return;
      }

      try {
        name = playlistMeta.name;
      } catch {}

      setPlaylistName(name);
      setLoadedPlaylistId(playlistId);
      setTracks(uniqueTracks);
      setSelectedTrackId(null);
      setCanAnswer(false);
      setScore(initialScore);
      setUsedTrackIds([]);
      if (uniqueTracks.length >= 4) {
        const picked = pickRound(uniqueTracks, []);
        setRound(picked.round);
        setUsedTrackIds(picked.usedTrackIds);
      } else {
        setRound(null);
      }
      setStatus(
        `${uniqueTracks.length}曲を読み込みました。${
          uniqueTracks.length >= 4
            ? "イントロ再生でスタートできます。"
            : "4択には4曲以上必要ですが、曲一覧は取得できています。"
        }\n${diagnosticsText(diagnostics)}`
      );
    } catch (fetchError) {
      if (playlistRequestRef.current === requestId) {
        setAppError(createAppError(fetchError));
        setStatus("読み込みに失敗しました。URLやSpotifyの権限を確認して、もう一度お試しください。");
      }
    } finally {
      if (playlistRequestRef.current === requestId) {
        setLoading(false);
      }
      playlistLoadingRef.current = false;
    }
  }, [clearPlaybackTimers, ensureFreshToken, isPlaying, playlistInput]);

  const stopPlayback = useCallback(async () => {
    const player = playerRef.current;
    if (!player) return;
    const pending = pausePromiseRef.current.then(() => player.pause());
    pausePromiseRef.current = pending.catch(() => undefined);
    await pending;
  }, []);

  const playIntro = useCallback(
    async (track: SpotifyTrack) => {
      if (playbackBusyRef.current || playlistLoadingRef.current) {
        return false;
      }
      if (!track?.uri) {
        setAppError({
          title: "再生する曲が見つかりません",
          detail: "現在の問題の曲情報が空です。次の問題を読み込み直してください。",
          tips: ["Next QuestionまたはResetを押して、問題を作り直してください。"]
        });
        return false;
      }

      playbackBusyRef.current = true;
      setIsPlaybackBusy(true);
      setAppError(null);
      const durationSeconds = introSeconds;
      const sessionId = playbackSessionRef.current + 1;
      playbackSessionRef.current = sessionId;
      if (!deviceId) {
        playbackBusyRef.current = false;
        setIsPlaybackBusy(false);
        setAppError({
          title: "Spotifyプレイヤーが未準備です",
          detail: "Spotify Web Playback SDKの接続が完了していません。",
          tips: ["ログイン後に数秒待ってから、もう一度試してください。"]
        });
        return false;
      }

      clearPlaybackTimers();
      playbackSessionRef.current = sessionId;

      try {
        await playerRef.current?.activateElement?.();
        await pausePromiseRef.current;
        const fresh = await ensureFreshToken();
        if (!fresh) throw new Error("Spotifyに再ログインしてください。");
        await playerRef.current?.setVolume?.(volumeRef.current / 100).catch(() => undefined);

        await spotifyFetch<void>("/me/player", fresh.accessToken, {
          method: "PUT",
          body: JSON.stringify({ device_ids: [deviceId], play: false })
        });

        await spotifyFetch<void>(
          `/me/player/repeat?state=off&device_id=${encodeURIComponent(deviceId)}`,
          fresh.accessToken,
          { method: "PUT" }
        ).catch(() => undefined);

        const previousState = await playerRef.current?.getCurrentState().catch(() => null);
        const previousUri = previousState?.track_window.current_track.uri;
        await spotifyFetch<void>(
          `/me/player/play?device_id=${encodeURIComponent(deviceId)}`,
          fresh.accessToken,
          {
            method: "PUT",
            body: JSON.stringify({
              uris: [track.uri],
              position_ms: 0
            })
          }
        );

        const requestStarted = Date.now();
        playStartedAtRef.current = null;
        setIsPlaying(true);
        setCanAnswer(true);
        setCountdown(durationSeconds);
        setStatus("曲を読み込んでいます...");

        const monitor = async () => {
          if (playbackSessionRef.current !== sessionId) return;
          try {
            const state = await playerRef.current?.getCurrentState();
            if (playbackSessionRef.current !== sessionId) return;
            const currentUri = state?.track_window.current_track.uri;
            const isCurrentTrack = currentUri === track.uri || Boolean(currentUri && currentUri !== previousUri);
            if (state && !state.paused && isCurrentTrack) {
              if (playStartedAtRef.current === null) {
                playStartedAtRef.current = Date.now() - state.position;
                setIsPlaying(true);
                setStatus(`${introSecondsRef.current}秒イントロを再生中です。`);
              }
              const currentDuration = introSecondsRef.current;
              setCountdown(Math.max(0, Math.ceil(currentDuration - state.position / 1000)));
              if (state.position >= currentDuration * 1000) {
                clearPlaybackTimers();
                setIsPlaybackBusy(true);
                playbackBusyRef.current = true;
                void stopPlayback().catch((error) => setAppError(createAppError(error))).finally(() => {
                  playbackBusyRef.current = false;
                  setIsPlaybackBusy(false);
                  setIsPlaying(false);
                  setCountdown(0);
                  setStatus("曲名を選んでください。");
                });
                return;
              }
            }
          } catch (error) {
            console.warn("Playback state check failed", error);
          }
          if (playbackSessionRef.current === sessionId && playStartedAtRef.current === null && Date.now() - requestStarted > 15000) {
            clearPlaybackTimers();
            setIsPlaying(false);
            setCanAnswer(false);
            setStatus("再生を確認できませんでした。Play Introで再試行してください。");
            void stopPlayback().catch(() => undefined);
            return;
          }
          if (playbackSessionRef.current === sessionId) {
            countdownTimerRef.current = window.setTimeout(monitor, 120);
          }
        };
        countdownTimerRef.current = window.setTimeout(monitor, 120);
        return true;
      } catch (playError) {
        await stopPlayback().catch(() => undefined);
        if (isDeviceNotFoundError(playError)) {
          setDeviceId(null);
          setSdkReady(false);
          void playerRef.current?.connect().catch(() => undefined);
          setStatus("Spotifyプレイヤーを再接続しています。数秒後にもう一度Play Introを押してください。");
          setAppError({
            title: "Spotifyプレイヤーの接続が切れました",
            detail:
              "Spotify側のWeb Playback SDKデバイスが見つからなくなりました。再接続を試しています。",
            tips: [
              "数秒待ってから、もう一度Play Introを押してください。",
              "別のSpotifyアプリやブラウザタブで再生先を切り替えている場合は、このブラウザを再生デバイスにしてください。",
              "何度も出る場合はページをリロードしてSpotifyログインし直してください。"
            ]
          });
        } else {
          setAppError(createAppError(playError));
        }
        setIsPlaying(false);
        setCountdown(0);
        return false;
      } finally {
        playbackBusyRef.current = false;
        setIsPlaybackBusy(false);
      }
    },
    [clearPlaybackTimers, deviceId, ensureFreshToken, introSeconds, stopPlayback]
  );

  const startRound = useCallback(async () => {
    if (
      playbackBusyRef.current ||
      nextLoadingRef.current ||
      playlistLoadingRef.current ||
      !round?.answer
    ) {
      return;
    }
    setSelectedTrackId(null);
    setCanAnswer(false);
    setIsAnswering(false);
    await playIntro(round.answer);
  }, [playIntro, round]);

  const nextRound = useCallback(async () => {
    if (
      nextLoadingRef.current ||
      playbackBusyRef.current ||
      playlistLoadingRef.current ||
      tracks.length < 4
    ) {
      return;
    }

    nextLoadingRef.current = true;
    setIsNextLoading(true);
    setCanAnswer(false);
    setIsAnswering(false);

    try {
      const picked = pickRound(tracks, usedTrackIds);
      setRound(picked.round);
      setUsedTrackIds(picked.usedTrackIds);
      setSelectedTrackId(null);
      setFlash(null);
      setStatus("Loading... 次の問題を準備しています。");
      await playIntro(picked.round.answer);
    } catch (error) {
      setAppError(createAppError(error));
      setStatus("次の問題の準備に失敗しました。もう一度Next Questionを押してください。");
    } finally {
      nextLoadingRef.current = false;
      setIsNextLoading(false);
    }
  }, [playIntro, tracks, usedTrackIds]);

  const choose = useCallback(
    async (trackId: string) => {
      const currentTrack = round?.answer;
      if (
        answeringRef.current ||
        playlistLoadingRef.current ||
        answered ||
        !round ||
        !currentTrack ||
        !canAnswer
      ) {
        return;
      }
      answeringRef.current = true;
      const isCorrect = trackId === currentTrack.id;
      playAnswerChime(isCorrect);
      setIsAnswering(true);
      setCanAnswer(false);
      clearPlaybackTimers();
      setSelectedTrackId(trackId);
      setIsPlaying(false);
      setCountdown(0);

      try {
        void stopPlayback().catch((error) => console.warn("Spotify playback pause failed", error));

        const answeredMs = playStartedAtRef.current
          ? Date.now() - playStartedAtRef.current
          : introSeconds * 1000;
        setScore((current) => {
          const nextStreak = isCorrect ? current.streak + 1 : 0;
          return {
            correct: current.correct + (isCorrect ? 1 : 0),
            total: current.total + 1,
            streak: nextStreak,
            bestStreak: Math.max(current.bestStreak, nextStreak),
            totalAnswerMs: current.totalAnswerMs + answeredMs
          };
        });
        setFlash(isCorrect ? "correct" : "miss");
        window.setTimeout(() => setFlash(null), 900);
        setStatus(isCorrect ? "正解です。次の問題へ進めます。" : "惜しい。答えを確認して次へ。");
      } catch (error) {
        setAppError(createAppError(error));
        setStatus("回答処理で問題が起きましたが、次の問題へ進めます。");
      } finally {
        answeringRef.current = false;
        setIsAnswering(false);
      }
    },
    [answered, canAnswer, clearPlaybackTimers, introSeconds, playAnswerChime, round, stopPlayback]
  );

  useEffect(() => {
    return () => {
      clearPlaybackTimers();
      playerRef.current?.disconnect();
      void chimeContextRef.current?.close().catch(() => undefined);
      chimeContextRef.current = null;
    };
  }, [clearPlaybackTimers]);

  return (
    <main className={`shell ${flash ? `flash-${flash}` : ""}`}>
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <div className="app-frame">
        <ControlPanel
          token={token}
          sdkReady={sdkReady}
          deviceReady={Boolean(deviceId)}
          playlistInput={playlistInput}
          savedPlaylists={savedPlaylists}
          savedName={savedName}
          onSavedName={setSavedName}
          onSavePlaylist={savePlaylist}
          onRemoveSavedPlaylist={removeSavedPlaylist}
          onLoadSavedPlaylist={(id) => { setPlaylistInput(id); void fetchPlaylist(id); }}
          playlistName={playlistName}
          trackCount={tracks.length}
          loading={loading}
          introSeconds={introSeconds}
          volume={volume}
          onVolume={changeVolume}
          score={score}
          averageAnswerMs={averageAnswerMs}
          status={status}
          appError={appError}
          playlistDebugInfo={playlistDebugInfo}
          canStart={Boolean(
            round?.answer &&
              sdkReady &&
              deviceId &&
              !loading &&
              !isPlaybackBusy &&
              !isNextLoading &&
              !isAnswering &&
              !isPlaying
          )}
          isBusy={loading || isPlaybackBusy || isNextLoading || isAnswering}
          onLogin={login}
          onLogout={logout}
          onPlaylistInput={setPlaylistInput}
          onFetchPlaylist={() => void fetchPlaylist()}
          onIntroSeconds={changeIntroSeconds}
          onStartRound={startRound}
          onReset={resetGame}
          answerMode={answerMode}
          onAnswerMode={setAnswerMode}
          modeLocked={isPlaying || canAnswer || isPlaybackBusy || isNextLoading || isAnswering || loading}
        />
        <QuizStage
          loading={loading}
          round={round}
          tracks={tracks}
          answered={answered}
          selectedTrackId={selectedTrackId}
          correct={correct}
          isPlaying={isPlaying}
          canAnswer={canAnswer}
          isPlaybackBusy={isPlaybackBusy}
          isNextLoading={isNextLoading}
          isAnswering={isAnswering}
          countdown={countdown}
          introSeconds={introSeconds}
          score={score}
          averageAnswerMs={averageAnswerMs}
          onChoose={choose}
          answerMode={answerMode}
          onTextAnswer={(value) => {
            if (!round || !normalizeAnswer(value)) return;
            const answer = normalizeAnswer(value);
            const matches = [round.answer.name, ...round.answer.artists.map((artist) => artist.name)]
              .some((name) => normalizeAnswer(name) === answer);
            void choose(matches ? round.answer.id : "__text_incorrect__");
          }}
          onNextRound={nextRound}
        />
      </div>
    </main>
  );
}

function ControlPanel({
  volume,
  onVolume,
  answerMode,
  onAnswerMode,
  modeLocked,
  token,
  sdkReady,
  deviceReady,
  playlistInput,
  savedPlaylists,
  savedName,
  onSavedName,
  onSavePlaylist,
  onRemoveSavedPlaylist,
  onLoadSavedPlaylist,
  playlistName,
  trackCount,
  loading,
  introSeconds,
  score,
  averageAnswerMs,
  status,
  appError,
  playlistDebugInfo,
  canStart,
  isBusy,
  onLogin,
  onLogout,
  onPlaylistInput,
  onFetchPlaylist,
  onIntroSeconds,
  onStartRound,
  onReset
}: {
  volume: number;
  onVolume: (value: number) => void;
  answerMode: AnswerMode;
  onAnswerMode: (mode: AnswerMode) => void;
  modeLocked: boolean;
  token: StoredToken | null;
  sdkReady: boolean;
  deviceReady: boolean;
  playlistInput: string;
  savedPlaylists: SavedPlaylist[];
  savedName: string;
  onSavedName: (name: string) => void;
  onSavePlaylist: () => void;
  onRemoveSavedPlaylist: (id: string) => void;
  onLoadSavedPlaylist: (id: string) => void;
  playlistName: string;
  trackCount: number;
  loading: boolean;
  introSeconds: number;
  score: ScoreState;
  averageAnswerMs: number;
  status: string;
  appError: AppError | null;
  playlistDebugInfo: PlaylistDebugInfo | null;
  canStart: boolean;
  isBusy: boolean;
  onLogin: () => void;
  onLogout: () => void;
  onPlaylistInput: (value: string) => void;
  onFetchPlaylist: () => void;
  onIntroSeconds: (seconds: number) => void;
  onStartRound: () => void;
  onReset: () => void;
}) {
  return (
    <aside className="control-panel glass-card">
      <div className="brand">
        <div className="brand-mark">
          <span />
        </div>
        <div>
          <p className="eyebrow">MIDNIGHT INTRO SHOW</p>
          <h1>Intro Quiz FM</h1>
        </div>
      </div>

      <div className="login-strip">
        <span className={`signal ${token ? "on" : ""}`} />
        <div>
          <strong>{token ? "Spotify Connected" : "Spotify Offline"}</strong>
          <small>{sdkReady && deviceReady ? "Player ready" : "Waiting for SDK"}</small>
        </div>
      </div>

      <div className="button-row">
        {token ? (
          <button className="button ghost" disabled={isBusy} onClick={onLogout}>
            Logout
          </button>
        ) : (
          <button className="button primary" onClick={onLogin}>
            Spotify Login
          </button>
        )}
        <button className="button danger" disabled={isBusy} onClick={onReset} title="スコアと問題をリセット">
          Reset
        </button>
      </div>

      <div className="field volume-field">
        <label htmlFor="quiz-volume">音量 <strong>{volume}%</strong></label>
        <input id="quiz-volume" type="range" min="0" max="100" step="1" value={volume} onChange={(event) => onVolume(Number(event.target.value))} />
      </div>

      <div className="field">
        <label htmlFor="playlist-url">Playlist URL / ID</label>
        <div className="input-row">
          <input
            id="playlist-url"
            value={playlistInput}
            placeholder="open.spotify.com/playlist/..."
            onChange={(event) => onPlaylistInput(event.target.value)}
          />
          <button
            className="button compact"
            disabled={!token || isBusy}
            onClick={onFetchPlaylist}
          >
            {loading ? "Loading..." : "Load"}
          </button>
        </div>
      </div>

      <div className="field saved-playlists">
        <label htmlFor="saved-name">保存名（任意）</label>
        <div className="input-row">
          <input id="saved-name" value={savedName} onChange={(event) => onSavedName(event.target.value)} placeholder="例：お気に入り" />
          <button className="button compact" disabled={!playlistInput.trim()} onClick={onSavePlaylist}>保存</button>
        </div>
        {savedPlaylists.length > 0 && (
          <>
          <span>保存済みプレイリスト</span>
          <ul className="saved-list" aria-label="保存済みプレイリスト">
            {savedPlaylists.map((entry) => (
              <li key={entry.id}>
                <button className="saved-load" disabled={!token || isBusy} onClick={() => onLoadSavedPlaylist(entry.id)} title={`${entry.name}を読み込む`}>{entry.name}</button>
                <button className="saved-delete" onClick={() => onRemoveSavedPlaylist(entry.id)} aria-label={`${entry.name}を削除`} title="削除">×</button>
              </li>
            ))}
          </ul>
          </>
        )}
      </div>

      <div className="field">
        <span>回答モード</span>
        <div className="segment answer-mode" role="group" aria-label="回答モード">
          <button type="button" className={answerMode === "choice" ? "active" : ""} aria-pressed={answerMode === "choice"} disabled={modeLocked} onClick={() => onAnswerMode("choice")}>4択</button>
          <button type="button" className={answerMode === "text" ? "active" : ""} aria-pressed={answerMode === "text"} disabled={modeLocked} onClick={() => onAnswerMode("text")}>文字入力</button>
        </div>
      </div>

      <div className="field">
        <span>Intro Length</span>
        <div className="segment">
          {INTRO_SECONDS.map((seconds) => (
            <button
              key={seconds}
              className={introSeconds === seconds ? "active" : ""}
              onClick={() => onIntroSeconds(seconds)}
            >
              {seconds}s
            </button>
          ))}
        </div>
      </div>

      <button
        className="button primary full pulse"
        disabled={!canStart}
        onClick={onStartRound}
      >
        {isBusy && !loading ? "Preparing..." : "Play Intro"}
      </button>

      <ScoreBoard
        score={score}
        averageAnswerMs={averageAnswerMs}
        introSeconds={introSeconds}
      />

      {playlistName ? (
        <div className="playlist-chip">
          <span>{playlistName}</span>
          <strong>{trackCount} tracks</strong>
        </div>
      ) : null}

      {loading ? <LoadingSkeleton /> : null}

      <div className="status-card">
        <span>STATUS</span>
        <p>{status}</p>
      </div>

      {appError ? <ErrorCard error={appError} /> : null}
      {playlistDebugInfo ? <PlaylistDebugCard debugInfo={playlistDebugInfo} /> : null}
    </aside>
  );
}

function QuizStage({
  answerMode,
  onTextAnswer,
  loading,
  round,
  tracks,
  answered,
  selectedTrackId,
  correct,
  isPlaying,
  canAnswer,
  isPlaybackBusy,
  isNextLoading,
  isAnswering,
  countdown,
  introSeconds,
  score,
  averageAnswerMs,
  onChoose,
  onNextRound
}: {
  answerMode: AnswerMode;
  onTextAnswer: (value: string) => void;
  loading: boolean;
  round: QuizRound | null;
  tracks: SpotifyTrack[];
  answered: boolean;
  selectedTrackId: string | null;
  correct: boolean | null;
  isPlaying: boolean;
  canAnswer: boolean;
  isPlaybackBusy: boolean;
  isNextLoading: boolean;
  isAnswering: boolean;
  countdown: number;
  introSeconds: number;
  score: ScoreState;
  averageAnswerMs: number;
  onChoose: (trackId: string) => void;
  onNextRound: () => void;
}) {
  const [textAnswer, setTextAnswer] = useState("");
  useEffect(() => { setTextAnswer(""); }, [round, answerMode]);
  const coverUrl = round?.answer.album?.images?.[0]?.url ?? "";

  return (
    <section className="quiz-stage glass-card">
      <div className="top-metrics">
        <Metric label="Correct" value={`${score.correct}/${score.total}`} />
        <Metric label="Streak" value={`${score.streak}`} />
        <Metric label="Avg" value={score.total ? formatSeconds(averageAnswerMs) : "-"} />
        <Metric label="Level" value={difficultyLabel(introSeconds)} />
      </div>

      {loading ? (
        <StageSkeleton />
      ) : round ? (
        <>
          {isNextLoading ? (
            <div className="next-loading" role="status">
              Loading...
            </div>
          ) : null}
          <div className="stage-grid">
            <div className={`cover-stage ${answered ? "revealed" : "hidden-cover"}`}>
              {answered && coverUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={coverUrl} alt={`${round.answer.album?.name ?? round.answer.name} cover`} />
              ) : (
                <div className="cover-placeholder" />
              )}
              {!answered ? <div className="noise-mask" /> : null}
              <div className="countdown-orb">
                <span>{isPlaying ? countdown : introSeconds}</span>
                <small>{isPlaying ? "LISTEN" : "SEC"}</small>
              </div>
            </div>

            <div className="question-zone">
              <p className="eyebrow neon">INTRO ATTACK</p>
              <h2>このイントロ、何秒でわかる？</h2>
              <Waveform active={isPlaying} />
              <p className="lead">
                {canAnswer
                  ? "ジャケットは回答まで封印中。耳だけでタイトルを掴んでください。"
                  : "Play Introを押すと回答できます。"}
              </p>

              {answered ? (
                <div className={`judge ${correct ? "correct" : "miss"}`}>
                  {correct ? "CORRECT!" : "MISS..."}
                </div>
              ) : null}
            </div>
          </div>

          {answerMode === "choice" ? <div className="choices">
            {round.choices.map((track, index) => {
              const isSelected = selectedTrackId === track.id;
              const isAnswer = round.answer.id === track.id;
              const className = [
                "choice",
                answered && isAnswer ? "correct" : "",
                answered && isSelected && !isAnswer ? "wrong" : ""
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <button
                  key={track.id}
                  className={className}
                  disabled={
                    loading ||
                    isAnswering ||
                    answered ||
                    !canAnswer
                  }
                  onClick={() => onChoose(track.id)}
                >
                  <span className="choice-index">{String.fromCharCode(65 + index)}</span>
                  <span>{track.name}</span>
                </button>
              );
            })}
          </div> : (
            <form className="text-answer" onSubmit={(event) => { event.preventDefault(); if (textAnswer.trim()) onTextAnswer(textAnswer); }}>
              <label htmlFor="text-answer">曲名またはアーティスト名</label>
              <div className="text-answer-row">
                <input id="text-answer" value={textAnswer} onChange={(event) => setTextAnswer(event.target.value)} disabled={answered || loading || isAnswering} placeholder="答えを入力" autoComplete="off" />
                <button className="button primary" type="submit" disabled={!textAnswer.trim() || answered || !canAnswer || loading || isAnswering}>回答</button>
              </div>
            </form>
          )}

          {answered ? (
            <div className="answer-card">
              <div>
                <p className="eyebrow">ANSWER</p>
                <h3>{round.answer.name}</h3>
                <p>{round.answer.artists.map((artist) => artist.name).join(", ")}</p>
              </div>
              <button
                className="button primary"
                disabled={isNextLoading || isPlaybackBusy || isAnswering}
                onClick={onNextRound}
              >
                {isNextLoading ? "Loading..." : "Next Question"}
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <div className="empty-stage">
          <div className="empty-disc">
            <span />
          </div>
          <p className="eyebrow neon">READY CHECK</p>
          <h2>プレイリストを読み込むと開演します</h2>
          <p>
            Spotify Login、Playlist Load、Play Intro の順でスタート。
            4曲以上あれば4択クイズになります。
          </p>
          {tracks.length ? (
            <div className="mini-track-list">
              {tracks.slice(0, 8).map((track) => (
                <span key={track.id}>{track.name}</span>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function ScoreBoard({
  score,
  averageAnswerMs,
  introSeconds
}: {
  score: ScoreState;
  averageAnswerMs: number;
  introSeconds: number;
}) {
  return (
    <div className="score-grid">
      <Metric label="Score" value={`${score.correct}/${score.total}`} />
      <Metric label="Streak" value={`${score.streak}`} />
      <Metric label="Best" value={`${score.bestStreak}`} />
      <Metric label="Avg" value={score.total ? formatSeconds(averageAnswerMs) : "-"} />
      <Metric label="Level" value={difficultyLabel(introSeconds)} wide />
    </div>
  );
}

function Metric({
  label,
  value,
  wide = false
}: {
  label: string;
  value: string;
  wide?: boolean;
}) {
  return (
    <div className={`metric ${wide ? "wide" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function Waveform({ active }: { active: boolean }) {
  return (
    <div className={`waveform ${active ? "active" : ""}`} aria-hidden="true">
      {Array.from({ length: 34 }).map((_, index) => (
        <span key={index} style={{ animationDelay: `${index * 0.035}s` }} />
      ))}
    </div>
  );
}

function ErrorCard({ error }: { error: AppError }) {
  return (
    <div className="error-card">
      <strong>{error.title}</strong>
      {error.url ? <code>{error.url}</code> : null}
      <p>{error.detail}</p>
      <ul>
        {error.tips.map((tip) => (
          <li key={tip}>{tip}</li>
        ))}
      </ul>
    </div>
  );
}

function PlaylistDebugCard({ debugInfo }: { debugInfo: PlaylistDebugInfo }) {
  return (
    <div className="debug-card">
      <strong>Playlist Debug</strong>
      <dl>
        <div>
          <dt>login user</dt>
          <dd>
            {debugInfo.currentUserName ?? "-"} / {debugInfo.currentUserId}
          </dd>
        </div>
        <div>
          <dt>playlist owner</dt>
          <dd>
            {debugInfo.ownerName ?? "-"} / {debugInfo.ownerId}
          </dd>
        </div>
        <div>
          <dt>owner match</dt>
          <dd>{debugInfo.ownerMatchesCurrentUser ? "YES" : "NO"}</dd>
        </div>
      </dl>
      <p>consoleにも items[0] を JSON.stringify して出しています。</p>
      <pre>{debugInfo.rawItemSample}</pre>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="loading-list" aria-label="Loading playlist">
      <span />
      <span />
      <span />
    </div>
  );
}

function StageSkeleton() {
  return (
    <div className="stage-skeleton">
      <div />
      <span />
      <span />
      <span />
    </div>
  );
}

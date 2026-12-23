"use client";

import React, { useEffect, useState, useRef, useCallback, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import PosterDialog, { type PosterData } from "./PosterDialog";
import { getEpisode, updateEpisode, deleteEpisode, listCollections, listFavoriteEpisodes, createCollection, formatTimestamp, formatDuration, formatDate, getExportUrl, sendChatMessage, listChatMessages, requestChapterDeepRead, requestEpisodeArticle, startBatchDeepRead, getBatchDeepReadStatus, cancelBatchDeepRead, setFavorite, setMyTags, reportEvents, listChatSessions, createChatSession, listSessionMessages, sendSessionMessage, renameChatSession, deleteChatSession, type ChatMsg, type ChatAnchor, type ChatSession, type BatchStatus } from "@/lib/api";
import { normalizeMathDelimiters } from "@/lib/markdown";
import { useAuth } from "@/lib/auth";
import type { Article, Collection, Episode } from "@/lib/types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractYouTubeId(url: string): string | null {
  const m = url.match(/(?:youtube\.com\/watch\?.*v=|youtu\.be\/)([\w-]{11})/) ?? url.match(/youtube\.com\/embed\/([\w-]{11})/);
  return m ? m[1] : null;
}

function extractBilibiliId(url: string): string | null {
  const m = url.match(/bilibili\.com\/video\/(BV[\w]+)/i) ?? url.match(/b23\.tv\/(BV[\w]+)/i);
  return m ? m[1] : null;
}

function extractXTweetId(url: string): string | null {
  const m = url.match(/(?:twitter\.com|x\.com)\/\w+\/status\/(\d+)/);
  return m ? m[1] : null;
}

const platformIcons: Record<string, string> = {
  youtube: "🎬", bilibili: "📺", spotify: "🎵",
  apple: "🍎", twitter: "𝕏", xiaoyuzhou: "🎧", default: "🎙️",
};

// ---------------------------------------------------------------------------
// Player handle
// ---------------------------------------------------------------------------

interface PlayerHandle {
  seekTo: (t: number) => void;
  getCurrentTime: () => number;
}

// ---------------------------------------------------------------------------
// Audio Player
// ---------------------------------------------------------------------------

function AudioPlayer({ sources, onReady, onTimeUpdate, onPlaybackFinished, autoPlay }: {
  sources: string[];
  onReady?: (h: PlayerHandle) => void;
  onTimeUpdate?: (t: number) => void;
  /** Fired when the LAST part finishes playing (whole episode done). */
  onPlaybackFinished?: () => void;
  /** Try to start playback as soon as the timeline is ready (autoplay queue). */
  autoPlay?: boolean;
}) {
  const onFinishedRef = useRef(onPlaybackFinished);
  onFinishedRef.current = onPlaybackFinished;
  const autoPlayRef = useRef(autoPlay);
  autoPlayRef.current = autoPlay;
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [durations, setDurations] = useState<number[]>(() => sources.map(() => 0));
  const [partIndex, setPartIndex] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [volume, setVolume] = useState(1);
  const progressRef = useRef<HTMLDivElement>(null);

  // Cumulative start offsets per part + total duration (global timeline).
  const offsets = useMemo(() => {
    const out: number[] = [];
    let acc = 0;
    for (const d of durations) { out.push(acc); acc += d || 0; }
    return out;
  }, [durations]);
  const totalDuration = useMemo(() => durations.reduce((a, d) => a + (d || 0), 0), [durations]);
  const durationsReady = totalDuration > 0;
  const autoPlayTriedRef = useRef(false);

  // Refs mirroring the timeline so event listeners always read fresh values.
  const offsetsRef = useRef(offsets);
  const partIndexRef = useRef(partIndex);
  const durationsRef = useRef(durations);
  const sourcesRef = useRef(sources);
  const wasPlayingRef = useRef(false);
  const speedRef = useRef(speed);
  const volumeRef = useRef(volume);
  const pendingPartSeekRef = useRef<number | null>(null); // local time, applied after part switch
  const pendingGlobalSeekRef = useRef<number | null>(null); // global time, applied once durations known
  const onReadyFiredRef = useRef(false);
  useEffect(() => { offsetsRef.current = offsets; }, [offsets]);
  useEffect(() => { partIndexRef.current = partIndex; }, [partIndex]);
  useEffect(() => { durationsRef.current = durations; }, [durations]);
  useEffect(() => { sourcesRef.current = sources; }, [sources]);

  const globalToLocal = useCallback((t: number): { part: number; local: number } => {
    const offs = offsetsRef.current;
    const durs = durationsRef.current;
    let part = 0;
    for (let i = 0; i < offs.length; i++) {
      if (offs[i] <= t && (durs[i] || 0) > 0) part = i;
    }
    return { part, local: Math.max(0, t - offs[part]) };
  }, []);

  const seekToGlobal = useCallback((t: number) => {
    const total = durationsRef.current.reduce((a, d) => a + (d || 0), 0);
    if (total <= 0) { pendingGlobalSeekRef.current = t; return; }
    const { part, local } = globalToLocal(Math.max(0, Math.min(t, total)));
    if (part !== partIndexRef.current) {
      pendingPartSeekRef.current = local;
      setPartIndex(part);
    } else if (audioRef.current) {
      audioRef.current.currentTime = local;
    }
  }, [globalToLocal]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const applyPendingGlobalSeek = () => {
      if (pendingGlobalSeekRef.current !== null && durationsRef.current.reduce((a, d) => a + (d || 0), 0) > 0) {
        const t = pendingGlobalSeekRef.current;
        pendingGlobalSeekRef.current = null;
        seekToGlobal(t);
      }
    };
    const handle: PlayerHandle = { seekTo: seekToGlobal, getCurrentTime: () => offsetsRef.current[partIndexRef.current] + audio.currentTime };
    const onLoaded = () => {
      // Autoplay queue: start as soon as the first part is playable. Browsers
      // may refuse without a fresh gesture — that's fine, just don't retry.
      if (autoPlayRef.current && !autoPlayTriedRef.current) {
        autoPlayTriedRef.current = true;
        audioRef.current?.play().catch(() => {});
      }
      setDurations((prev) => {
        const next = [...prev];
        next[partIndexRef.current] = audio.duration || 0;
        return next;
      });
      audio.playbackRate = speedRef.current;
      audio.volume = volumeRef.current;
      const seekLocal = pendingPartSeekRef.current;
      if (seekLocal !== null) {
        audio.currentTime = seekLocal;
        pendingPartSeekRef.current = null;
      }
      if (!onReadyFiredRef.current) { onReadyFiredRef.current = true; onReady?.(handle); }
      applyPendingGlobalSeek();
      // Part switch while playing (natural "ended" → next part): keep going.
      if (seekLocal !== null && wasPlayingRef.current) audio.play().catch(() => {});
    };
    const onTime = () => { const t = offsetsRef.current[partIndexRef.current] + audio.currentTime; setCurrentTime(t); onTimeUpdate?.(t); };
    const onPlay = () => { setPlaying(true); wasPlayingRef.current = true; };
    const onPause = () => { setPlaying(false); wasPlayingRef.current = false; };
    const onEnded = () => {
      const next = partIndexRef.current + 1;
      if (next < sourcesRef.current.length) {
        if (pendingPartSeekRef.current === null) {
          pendingPartSeekRef.current = 0;
          setPartIndex(next);
          // autoplay continues via onLoaded + wasPlayingRef
        }
      } else {
        // Whole episode finished — let the host decide (autoplay queue).
        onFinishedRef.current?.();
      }
    };
    audio.addEventListener("loadedmetadata", onLoaded);
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onEnded);
    return () => { audio.removeEventListener("loadedmetadata", onLoaded); audio.removeEventListener("timeupdate", onTime); audio.removeEventListener("play", onPlay); audio.removeEventListener("pause", onPause); audio.removeEventListener("ended", onEnded); };
  }, [sources, seekToGlobal, onReady, onTimeUpdate]);

  // Continue playback seamlessly when the next part's metadata arrives after an "ended" switch.
  // (Handled inside onLoaded: pending seek + wasPlayingRef → audio.play().)

  // Probe metadata of every part in parallel to build the global timeline.
  useEffect(() => {
    let cancelled = false;
    const elems: HTMLAudioElement[] = [];
    setDurations(sources.map(() => 0));
    sources.forEach((src, i) => {
      const probe = new Audio();
      probe.preload = "metadata";
      probe.src = src;
      probe.addEventListener("loadedmetadata", () => {
        if (cancelled || !isFinite(probe.duration) || probe.duration <= 0) return;
        setDurations((prev) => {
          if (prev[i] && Math.abs(prev[i] - probe.duration) < 0.5) return prev;
          const next = [...prev];
          while (next.length < sources.length) next.push(0);
          next[i] = probe.duration;
          return next;
        });
      });
      elems.push(probe);
    });
    return () => { cancelled = true; elems.forEach((a) => { a.removeAttribute("src"); a.load(); }); };
  }, [sources]);

  const togglePlay = () => { const a = audioRef.current; if (!a) return; playing ? a.pause() : a.play(); };
  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = progressRef.current?.getBoundingClientRect();
    if (!rect || !durationsReady) return;
    seekToGlobal(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * totalDuration);
  };
  const changeSpeed = () => { const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]; const next = speeds[(speeds.indexOf(speed) + 1) % speeds.length]; setSpeed(next); speedRef.current = next; if (audioRef.current) audioRef.current.playbackRate = next; };
  const skip = (d: number) => seekToGlobal(currentTime + d);

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-4">
      <audio ref={audioRef} src={sources[partIndex]} preload="metadata" />
      {partIndex + 1 < sources.length && <audio src={sources[partIndex + 1]} preload="auto" className="hidden" />}
      <div className="flex items-center gap-3">
        <button onClick={() => skip(-15)} className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300 transition-colors" title="Back 15s">
          <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5"><path d="M11.99 5V1l-5 5 5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6h-2c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/><text x="12" y="16" textAnchor="middle" fontSize="7" fill="currentColor">15</text></svg>
        </button>
        <button onClick={togglePlay} className="w-10 h-10 rounded-full bg-blue-600 hover:bg-blue-700 text-white flex items-center justify-center transition-colors shadow-sm">
          {playing ? <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg> : <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5 ml-0.5"><path d="M8 5v14l11-7z"/></svg>}
        </button>
        <button onClick={() => skip(30)} className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300 transition-colors" title="Forward 30s">
          <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5"><path d="M12.01 5V1l5 5-5 5V7c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6h2c0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8z"/><text x="12" y="16" textAnchor="middle" fontSize="7" fill="currentColor">30</text></svg>
        </button>
        <span className="text-xs font-mono text-zinc-500 shrink-0 w-24 text-center">{formatTimestamp(currentTime)} / {formatTimestamp(totalDuration)}</span>
        <div ref={progressRef} onClick={handleProgressClick} className="flex-1 h-2 bg-zinc-200 dark:bg-zinc-700 rounded-full cursor-pointer group relative">
          <div className="h-full bg-blue-600 rounded-full transition-all relative" style={{ width: totalDuration ? `${(currentTime / totalDuration) * 100}%` : "0%" }}>
            <div className="absolute right-0 top-1/2 -translate-y-1/2 w-3.5 h-3.5 bg-blue-600 rounded-full shadow-md opacity-0 group-hover:opacity-100 transition-opacity" />
          </div>
        </div>
        {sources.length > 1 && <span className="text-[10px] font-mono text-zinc-400 shrink-0" title="Audio uploaded in parts">P{partIndex + 1}/{sources.length}</span>}
        <button onClick={changeSpeed} className="px-2 py-1 text-xs font-mono rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors">{speed}x</button>
        <div className="flex items-center gap-1">
          <button onClick={() => { const v = volume > 0 ? 0 : 1; setVolume(v); volumeRef.current = v; if (audioRef.current) audioRef.current.volume = v; }} className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300">
            {volume === 0 ? <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.796 8.796 0 0021 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 003.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/></svg> : <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>}
          </button>
          <input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => { const v = parseFloat(e.target.value); setVolume(v); volumeRef.current = v; if (audioRef.current) audioRef.current.volume = v; }} className="w-16 h-1 accent-blue-600" />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// YouTube IFrame API — one shared loader, kept off the critical path
// ---------------------------------------------------------------------------

let ytApiPromise: Promise<void> | null = null;

/**
 * Load `https://www.youtube.com/iframe_api` once per page.
 *
 * The embed iframe must NOT be created from this promise's callback. An iframe
 * that reaches the DOM only after the click's user activation has expired
 * makes YouTube's player initialise with `autoplay=1` into a dead black frame
 * (playerState stays -1, nothing renders). So we insert the iframe
 * synchronously inside the click handler and use this promise only to attach
 * the JS API to the iframe afterwards.
 */
function loadYouTubeApi(): Promise<void> {
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise<void>((resolve) => {
    if ((window as any).YT?.Player) { resolve(); return; }
    const prev = (window as any).onYouTubeIframeAPIReady;
    (window as any).onYouTubeIframeAPIReady = () => {
      if (typeof prev === "function") prev();
      resolve();
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    tag.async = true;
    document.head.appendChild(tag);
  });
  return ytApiPromise;
}

// ---------------------------------------------------------------------------
// YouTube Player — with imperative activate
// ---------------------------------------------------------------------------

function YouTubePlayer({ videoId, thumbnailUrl, autoActivate, onReady, onTimeUpdate }: {
  videoId: string;
  thumbnailUrl?: string | null;
  autoActivate?: boolean;
  onReady?: (h: PlayerHandle) => void;
  onTimeUpdate?: (t: number) => void;
}) {
  const [activated, setActivated] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const playerRef = useRef<any>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const thumb = thumbnailUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  // Warm the API while the poster is still on screen, so that by the time the
  // user clicks, the iframe can be inserted straight away.
  useEffect(() => { void loadYouTubeApi(); }, []);

  useEffect(() => { if (autoActivate && !activated) setActivated(true); }, [autoActivate]);

  // Attach the JS API to the iframe that is already in the DOM. `enablejsapi=1`
  // is part of the iframe src, so the player attaches without reloading it.
  useEffect(() => {
    if (!activated) return;
    let cancelled = false;
    loadYouTubeApi().then(() => {
      if (cancelled || !iframeRef.current) return;
      playerRef.current = new (window as any).YT.Player(iframeRef.current, {
        videoId,
        events: {
          onReady: () => {
            const handle: PlayerHandle = { seekTo: (t) => { playerRef.current?.seekTo(t, true); }, getCurrentTime: () => playerRef.current?.getCurrentTime() ?? 0 };
            onReady?.(handle);
            // The click that revealed this player already gave the page user
            // activation, so ask the player to start — otherwise the user has to
            // click YouTube's own play button a second time. If the browser
            // blocks it the player simply stays on its poster.
            try { playerRef.current?.playVideo?.(); } catch { /* autoplay blocked — poster stays */ }
            intervalRef.current = setInterval(() => { if (playerRef.current?.getPlayerState?.() === 1) onTimeUpdate?.(playerRef.current.getCurrentTime()); }, 250);
          },
        },
      });
    });
    return () => { cancelled = true; if (intervalRef.current) clearInterval(intervalRef.current); playerRef.current?.destroy?.(); playerRef.current = null; };
  }, [activated, videoId]);

  if (!activated) {
    return (
      <div className="relative w-full aspect-video rounded-xl overflow-hidden bg-black group cursor-pointer" onClick={() => setActivated(true)}>
        <img src={thumb} alt="Video thumbnail" className="w-full h-full object-cover" />
        <div className="absolute inset-0 flex items-center justify-center bg-black/20 group-hover:bg-black/30 transition-colors">
          <div className="w-16 h-16 rounded-full bg-red-600 flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform">
            <svg viewBox="0 0 24 24" fill="white" className="w-8 h-8 ml-1"><path d="M8 5v14l11-7z"/></svg>
          </div>
        </div>
        <a href={`https://www.youtube.com/watch?v=${videoId}`} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()} className="absolute bottom-3 right-3 text-white text-xs bg-black/60 hover:bg-black/80 rounded-lg px-2 py-1 transition-colors">Watch on YouTube ↗</a>
      </div>
    );
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  // `www.youtube.com`, not `youtube-nocookie.com`: the nocookie host never sends
  // YouTube cookies, so the embed is an anonymous request and YouTube's
  // anti-bot check rejects it with "Video unavailable / This content isn't
  // available." — measured side by side on the same page, same browser, same
  // video: `www.youtube.com/embed` renders, `youtube-nocookie.com/embed` does
  // not. `www.youtube.com` is also the host YouTube's own embed code uses.
  const src = `https://www.youtube.com/embed/${videoId}?enablejsapi=1&origin=${encodeURIComponent(origin)}&rel=0&modestbranding=1&cc_load_policy=0&autoplay=1`;
  return (
    <div className="w-full aspect-video rounded-xl overflow-hidden bg-black">
      <iframe
        ref={iframeRef}
        title="YouTube player"
        src={src}
        className="w-full h-full border-0"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
      />
    </div>
  );
}

function BilibiliPlayer({ bvid }: { bvid: string }) {
  return <iframe src={`https://player.bilibili.com/player.html?bvid=${bvid}&high_quality=1&danmaku=0&autoplay=0`} className="w-full aspect-video rounded-xl" allowFullScreen sandbox="allow-scripts allow-same-origin allow-popups" />;
}

function XTweetEmbed({ tweetId, url }: { tweetId: string; url: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!containerRef.current) return;
    let cancelled = false;
    function renderWidget() {
      if (cancelled || !containerRef.current) return;
      const w = (window as any).twttr;
      if (w?.widgets) w.widgets.createTweet(tweetId, containerRef.current, { theme: "dark", dnt: true, align: "center" }).then(() => { if (!cancelled) setLoaded(true); });
    }
    if ((window as any).twttr?.widgets) renderWidget();
    else { const tag = document.createElement("script"); tag.src = "https://platform.twitter.com/widgets.js"; tag.async = true; tag.onload = renderWidget; document.head.appendChild(tag); }
    return () => { cancelled = true; };
  }, [tweetId]);
  return (
    <div className="rounded-xl overflow-hidden">
      <div ref={containerRef} className="min-h-[200px]" />
      {!loaded && <a href={url} target="_blank" rel="noopener" className="block p-4 bg-zinc-900 rounded-xl text-center text-blue-400 hover:text-blue-300 transition-colors">View on X/Twitter ↗</a>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Markmap
// ---------------------------------------------------------------------------

function MarkmapView({ markdown }: { markdown: string }) {
  const svgRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { Transformer } = await import("markmap-lib");
      const { Markmap } = await import("markmap-view");
      if (cancelled || !svgRef.current) return;
      const { root } = new Transformer().transform(markdown);
      svgRef.current.innerHTML = "";
      Markmap.create(svgRef.current, { autoFit: true, duration: 300 }, root);
    })();
    return () => { cancelled = true; };
  }, [markdown]);
  return (
    <div className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden markmap-wrap" style={{ height: "min(70vh, 600px)", background: "#fff" }}>
      <svg ref={svgRef} className="w-full h-full" />
      <style>{`.markmap-wrap .markmap-node text, .markmap-wrap .markmap-foreign div { color: #1a1a2e !important; } .markmap-wrap .markmap-link { opacity: 0.7; }`}</style>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SPEAKER_COLORS = ["text-blue-600 dark:text-blue-400", "text-emerald-600 dark:text-emerald-400", "text-amber-600 dark:text-amber-400", "text-rose-600 dark:text-rose-400", "text-purple-600 dark:text-purple-400", "text-cyan-600 dark:text-cyan-400"];
function speakerColor(name: string): string { let h = 0; for (let i = 0; i < name.length; i++) h = ((h << 5) - h + name.charCodeAt(i)) | 0; return SPEAKER_COLORS[Math.abs(h) % SPEAKER_COLORS.length]; }

const TABS = ["Summary", "Article", "Chapters", "Mindmap", "Transcript", "Keywords", "Highlights", "Q&A", "Chat"] as const;
type TabName = (typeof TABS)[number];

// ---------------------------------------------------------------------------
// Timestamp-aware Markdown Renderer (supports [MM:SS] & [HH:MM:SS] click-to-seek)
// ---------------------------------------------------------------------------

function parseTimestampToSeconds(ts: string): number | null {
  const parts = ts.split(":").map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

const TIMESTAMP_TOKEN_RE = /(\[\d{1,2}:\d{2}(?::\d{2})?(?:[^\]]*)\])/g;
const TIMESTAMP_INNER_RE = /^\[(\d{1,2}:\d{2}(?::\d{2})?)(?:\s+([^\]]+))?\]$/;

function renderNodesWithTimestamps(
  children: React.ReactNode,
  seekTo?: (t: number) => void,
  canSeek?: boolean,
): React.ReactNode {
  if (!canSeek || !seekTo) return children;
  return React.Children.map(children, (child, idx) => {
    if (typeof child === "string") {
      const segments = child.split(TIMESTAMP_TOKEN_RE);
      if (segments.length === 1) return child;
      return segments.map((seg, i) => {
        const m = seg.match(TIMESTAMP_INNER_RE);
        if (!m) return seg;
        const sec = parseTimestampToSeconds(m[1]);
        if (sec === null) return seg;
        const note = m[2];
        return (
          <button
            key={`${idx}-${i}`}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              seekTo(sec);
            }}
            className="inline-flex items-center gap-1 mx-0.5 px-1.5 py-0.5 text-xs font-mono rounded-md bg-blue-100/80 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-800/60 transition-colors align-baseline cursor-pointer"
            title={`Jump to ${m[1]}`}
          >
            <span>▶ {m[1]}</span>
            {note && <span className="font-sans">{note}</span>}
          </button>
        );
      });
    }
    return child;
  });
}

// ---------------------------------------------------------------------------
// Mermaid 图表
// ---------------------------------------------------------------------------

/** mermaid 每次渲染都需要一个页面内唯一的 DOM id */
let mermaidSeq = 0;

function MermaidBlock({ chart }: { chart: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // 动态 import：页面里没有 mermaid 图时，这块 JS 根本不会被下载。
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          // 跟随系统配色：暗色下用 mermaid 的 dark 主题，
          // 否则浅底 SVG 贴在深色页面上非常刺眼。
          theme:
            typeof window !== "undefined" &&
            window.matchMedia("(prefers-color-scheme: dark)").matches
              ? "dark"
              : "default",
          // mermaid 默认会把报错 SVG 插进 document.body，在页面上留一堆垃圾。
          // 这里关掉它，改由下面的 catch 统一回退成源码。
          suppressErrorRendering: true,
        });
        const { svg } = await mermaid.render(`mermaid-${++mermaidSeq}`, chart);
        if (!cancelled) setSvg(svg);
      } catch (e: any) {
        if (!cancelled) setError(e?.message || String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chart]);

  // 语法有误时回退成源码，而不是让整篇文章渲染失败
  if (error) {
    return (
      <div className="my-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-300">
        <div className="font-medium mb-1">mermaid 图表语法有误，已回退为源码：</div>
        <pre className="whitespace-pre-wrap font-mono">{chart}</pre>
      </div>
    );
  }
  if (!svg) return <div className="my-2 text-xs text-zinc-400">图表渲染中…</div>;
  return (
    <div
      className="my-3 flex justify-center overflow-x-auto"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

/** 所有 markdown 渲染点共用的组件映射（正文、Article、AI 对话） */
function buildMarkdownComponents(
  seekTo?: (t: number) => void,
  canSeek?: boolean,
): Components {
  return {
    p: ({ children }) => <p>{renderNodesWithTimestamps(children, seekTo, canSeek)}</p>,
    li: ({ children }) => <li>{renderNodesWithTimestamps(children, seekTo, canSeek)}</li>,
    em: ({ children }) => <em>{renderNodesWithTimestamps(children, seekTo, canSeek)}</em>,
    strong: ({ children }) => <strong>{renderNodesWithTimestamps(children, seekTo, canSeek)}</strong>,
    code: ({ className, children, ...props }) => {
      const text = typeof children === "string" ? children.trim() : "";
      if (!className && TIMESTAMP_INNER_RE.test(text)) {
        return <>{renderNodesWithTimestamps(text, seekTo, canSeek)}</>;
      }
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    },
    // ```mermaid 代码块 → 图表；其余代码块保持原样
    pre: ({ children, ...props }) => {
      const child = React.Children.toArray(children)[0] as
        | React.ReactElement<{ className?: string; children?: React.ReactNode }>
        | undefined;
      const lang = /language-([\w-]+)/.exec(child?.props?.className ?? "")?.[1];
      if (lang === "mermaid") {
        const raw = child?.props?.children;
        const chart =
          typeof raw === "string" ? raw : Array.isArray(raw) ? raw.join("") : "";
        return <MermaidBlock chart={chart} />;
      }
      return <pre {...props}>{children}</pre>;
    },
  };
}

/** AI 对话里的 markdown 没有时间戳跳转，用一份固定的组件映射即可 */
const CHAT_MARKDOWN_COMPONENTS = buildMarkdownComponents();

function TimestampMarkdown({
  content,
  seekTo,
  canSeek,
}: {
  content: string;
  seekTo?: (t: number) => void;
  canSeek?: boolean;
}) {
  // 组件映射必须保持引用稳定：批量生成时页面每 2.5s 重渲染一次，
  // 每次新建映射会让整篇 markdown 子树跟着重渲染。
  const components = useMemo(
    () => buildMarkdownComponents(seekTo, canSeek),
    [seekTo, canSeek],
  );
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      components={components}
    >
      {normalizeMathDelimiters(content)}
    </ReactMarkdown>
  );
}

// ---------------------------------------------------------------------------
// Main Component — single-column layout
// ---------------------------------------------------------------------------

type DeepReadState = Record<number, { loading: boolean; content?: string; error?: string; collapsed?: boolean }>;

export default function EpisodeDetail({ id, initialTime }: { id: string; initialTime?: number }) {
  const router = useRouter();
  const { user } = useAuth();
  const canEdit = Boolean(user?.role === "admin" || user?.can_edit);
  const canDelete = Boolean(user?.role === "admin" || user?.can_delete);
  const canPublishPrivate = Boolean(user?.role === "admin" || user?.can_publish_private);

  const [episode, setEpisode] = useState<Episode | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [editingMeta, setEditingMeta] = useState(false);
  const [newTagInput, setNewTagInput] = useState("");
  const [myTagInput, setMyTagInput] = useState("");
  const [newCollectionName, setNewCollectionName] = useState("");
  const [metaSaving, setMetaSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<TabName>("Summary");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const playerHandleRef = useRef<PlayerHandle | null>(null);

  // Deep read state lives here so it survives tab switches
  const [deepReads, setDeepReads] = useState<DeepReadState>({});

  // YouTube: trigger activation from chapter click
  const [ytAutoActivate, setYtAutoActivate] = useState(false);
  // Autoplay queue (INV-1912): after the last audio part ends, jump to the
  // next favorite. Toggle persists in localStorage; the queued page starts
  // playback via a session flag.
  const [autoQueue, setAutoQueue] = useState(() => {
    try { return localStorage.getItem("lp-autoplay-next") !== "0"; } catch { return true; }
  });
  const [autoQueueStart, setAutoQueueStart] = useState(false);
  useEffect(() => {
    try {
      if (sessionStorage.getItem("lp-autoplay-go") === "1") {
        sessionStorage.removeItem("lp-autoplay-go");
        setAutoQueueStart(true);
      }
    } catch {}
  }, []);
  const queueBusyRef = useRef(false);
  const handlePlaybackFinished = useCallback(() => {
    if (!autoQueue || queueBusyRef.current) return;
    queueBusyRef.current = true;
    (async () => {
      try {
        const favorites = await listFavoriteEpisodes();
        const idx = favorites.findIndex((f) => f.id === id);
        if (idx >= 0 && favorites.length > 1) {
          const next = favorites[(idx + 1) % favorites.length];
          try { sessionStorage.setItem("lp-autoplay-go", "1"); } catch {}
          router.push(`/episodes/${next.id}`);
        }
      } finally {
        queueBusyRef.current = false;
      }
    })();
  }, [autoQueue, id, router]);

  // Anchored chat: a session to create as soon as ChatTab mounts/updates
  // (started from a chapter card or a text selection in Article/Transcript).
  const [pendingAnchorChat, setPendingAnchorChat] = useState<{ anchor: ChatAnchor; prefill?: string } | null>(null);
  const startAnchoredChat = useCallback((anchor: ChatAnchor, prefill?: string) => {
    setPendingAnchorChat({ anchor, prefill });
    setActiveTab("Chat");
  }, []);

  // Floating "Ask AI" button over text selections in content tabs.
  const [askSel, setAskSel] = useState<{ x: number; y: number; text: string; timeStart?: number } | null>(null);
  useEffect(() => {
    if (!["Article", "Chapters", "Transcript"].includes(activeTab)) {
      setAskSel(null);
      return;
    }
    const onMouseUp = (e: MouseEvent) => {
      const sel = window.getSelection();
      const text = sel?.toString().trim() ?? "";
      if (!sel || sel.isCollapsed || text.length < 3 || text.length > 600) {
        setAskSel(null);
        return;
      }
      // If the selection sits inside a timestamped element (transcript
      // sentences carry data-time), anchor the question to that moment too.
      const node = sel.anchorNode;
      const el = node?.nodeType === 1 ? (node as HTMLElement) : node?.parentElement ?? null;
      const timeEl = el?.closest("[data-time]");
      const parsed = timeEl ? parseFloat(timeEl.getAttribute("data-time") || "") : NaN;
      setAskSel({ x: e.clientX, y: e.clientY, text, timeStart: isNaN(parsed) ? undefined : parsed });
    };
    document.addEventListener("mouseup", onMouseUp);
    return () => document.removeEventListener("mouseup", onMouseUp);
  }, [activeTab]);

  useEffect(() => {
    if (!id) return;
    getEpisode(id).then((ep) => {
      setEpisode(ep);
      // Behavioral signal: detail page opened.
      reportEvents([{ episodeId: id, type: "view" }]);
      // Restore persisted deep reads from chapter data
      const restored: DeepReadState = {};
      ep.chapters.forEach((ch, i) => {
        if (ch.deepRead) restored[i] = { loading: false, content: ch.deepRead };
      });
      if (Object.keys(restored).length > 0) setDeepReads(restored);
    }).catch((e) => setError(e.message)).finally(() => setLoading(false));
    listCollections().then((res) => setCollections(res.collections || [])).catch(() => {});
  }, [id]);

  // Behavioral signal: play progress, throttled to one ping per 30s of playback.
  const lastProgressRef = useRef(0);
  useEffect(() => {
    if (currentTime - lastProgressRef.current < 30) return;
    lastProgressRef.current = currentTime;
    const duration = episode?.source.duration ?? 0;
    reportEvents([{
      episodeId: id,
      type: "play_progress",
      payload: duration > 0 ? { time: Math.round(currentTime * 10) / 10, progressPct: Math.round((currentTime / duration) * 100) } : undefined,
    }]);
  }, [currentTime, episode, id]);

  // Auto-mark as read (per-user) on open — once per visit, so a manual
  // "mark unread" toggle afterwards is respected.
  const autoMarkedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!episode || !user || episode.isRead) return;
    if (autoMarkedRef.current === episode.id) return;
    autoMarkedRef.current = episode.id;
    updateEpisode(id, { isRead: true })
      .then((updated) => setEpisode(updated))
      .catch(() => {});
  }, [episode, user, id]);

  const handleToggleRead = async () => {
    if (!episode) return;
    try {
      const updated = await updateEpisode(id, { isRead: !episode.isRead });
      setEpisode(updated);
    } catch (e: any) {
      alert(e.message || "更新已读状态失败");
    }
  };

  const handleToggleFavorite = async () => {
    if (!episode) return;
    const next = !episode.isFavorite;
    setEpisode({ ...episode, isFavorite: next }); // optimistic
    try {
      await setFavorite(id, next);
    } catch (e: any) {
      setEpisode((prev) => (prev ? { ...prev, isFavorite: !next } : prev));
      alert(e.message || "更新收藏状态失败");
    }
  };

  const handleSaveMyTags = async (tags: string[]) => {
    try {
      await setMyTags(id, tags);
      setEpisode((prev) => (prev ? { ...prev, myTags: tags } : prev));
    } catch (e: any) {
      alert(e.message || "更新个人标签失败");
    }
  };

  const handleAddTag = async () => {
    const tag = newTagInput.trim();
    if (!episode || !tag) return;
    if (episode.tags.includes(tag)) {
      setNewTagInput("");
      return;
    }
    setMetaSaving(true);
    try {
      const updated = await updateEpisode(id, { tags: [...episode.tags, tag] });
      setEpisode(updated);
      setNewTagInput("");
    } catch (e: any) {
      alert(e.message || "更新标签失败");
    } finally {
      setMetaSaving(false);
    }
  };

  const handleRemoveTag = async (tagToRemove: string) => {
    if (!episode) return;
    setMetaSaving(true);
    try {
      const updated = await updateEpisode(id, {
        tags: episode.tags.filter((t) => t !== tagToRemove),
      });
      setEpisode(updated);
    } catch (e: any) {
      alert(e.message || "删除标签失败");
    } finally {
      setMetaSaving(false);
    }
  };

  const handleChangeCollection = async (collectionId: string) => {
    if (!episode) return;
    setMetaSaving(true);
    try {
      const updated = await updateEpisode(id, {
        collectionId: collectionId || null,
      });
      setEpisode(updated);
    } catch (e: any) {
      alert(e.message || "更新合集失败");
    } finally {
      setMetaSaving(false);
    }
  };

  const handleCreateCollection = async () => {
    const name = newCollectionName.trim();
    if (!name) return;
    setMetaSaving(true);
    try {
      const col = await createCollection(name);
      setCollections((prev) => [col, ...prev]);
      setNewCollectionName("");
      const updated = await updateEpisode(id, { collectionId: col.id });
      setEpisode(updated);
    } catch (e: any) {
      alert(e.message || "创建合集失败");
    } finally {
      setMetaSaving(false);
    }
  };

  const handleToggleVisibility = async (newVisibility: "public" | "private") => {
    if (!episode) return;
    setMetaSaving(true);
    try {
      const updated = await updateEpisode(id, { visibility: newVisibility });
      setEpisode(updated);
    } catch (e: any) {
      alert(e.message || "切换可见性失败");
    } finally {
      setMetaSaving(false);
    }
  };

  const handleDeleteEpisode = async () => {
    if (!episode) return;
    if (!confirm(`确定要删除「${episode.source.title}」吗？此操作不可撤销。`)) return;
    try {
      await deleteEpisode(id);
      router.push("/");
    } catch (e: any) {
      alert(e.message || "删除失败");
    }
  };

  const seekTo = useCallback((time: number) => {
    if (playerHandleRef.current) {
      playerHandleRef.current.seekTo(time);
    } else {
      // If YouTube player not activated yet, activate it — seekTo will work once onReady fires
      setYtAutoActivate(true);
      // Store pending seek
      pendingSeekRef.current = time;
    }
  }, []);

  const pendingSeekRef = useRef<number | null>(null);
  const handlePlayerReady = useCallback((h: PlayerHandle) => {
    playerHandleRef.current = h;
    if (pendingSeekRef.current !== null) {
      h.seekTo(pendingSeekRef.current);
      pendingSeekRef.current = null;
    }
  }, []);

  // ?t= deep link: seek once after the episode loads. seekTo itself queues a
  // pending seek (and auto-activates the YouTube embed) until the player is
  // ready, so this fires exactly once and covers both player kinds.
  const deepLinkDoneRef = useRef(false);
  useEffect(() => {
    if (!episode || deepLinkDoneRef.current || !initialTime) return;
    deepLinkDoneRef.current = true;
    seekTo(initialTime);
  }, [episode, initialTime, seekTo]);

  // Embed candidates are collected from ALL registered sources (primary +
  // altSources), so an episode whose content lives on two platforms (e.g. X
  // video + YouTube twin) can offer both embeds.
  const embedCandidates = useMemo(() => {
    if (!episode) return [];
    type EmbedCandidate = { platform: "twitter" | "youtube" | "bilibili"; id: string; url: string; thumbnailUrl?: string };
    const candidates: EmbedCandidate[] = [];
    const urls = [episode.source.url, ...(episode.altSources ?? []).map((s) => s.url)];
    for (const url of urls) {
      const owner = url === episode.source.url ? episode.source : episode.altSources?.find((s) => s.url === url);
      const yt = extractYouTubeId(url);
      if (yt) { candidates.push({ platform: "youtube", id: yt, url, thumbnailUrl: owner?.thumbnailUrl ?? episode.source.thumbnailUrl }); continue; }
      const bv = extractBilibiliId(url);
      if (bv) { candidates.push({ platform: "bilibili", id: bv, url }); continue; }
      const tw = extractXTweetId(url);
      if (tw) candidates.push({ platform: "twitter", id: tw, url });
    }
    return candidates;
  }, [episode]);

  // Which embed renders first: the episode's explicit `embedPreference` when
  // it matches an available candidate, otherwise the built-in order prefers
  // the X video embed (twitter > youtube > bilibili).
  const preferredEmbed = useMemo(() => {
    if (embedCandidates.length === 0) return null;
    const pref = episode?.embedPreference;
    if (pref) {
      const hit = embedCandidates.find((c) => c.platform === pref);
      if (hit) return hit;
    }
    for (const p of ["twitter", "youtube", "bilibili"] as const) {
      const hit = embedCandidates.find((c) => c.platform === p);
      if (hit) return hit;
    }
    return embedCandidates[0];
  }, [embedCandidates, episode?.embedPreference]);
  const otherEmbeds = useMemo(
    () => embedCandidates.filter((c) => c !== preferredEmbed),
    [embedCandidates, preferredEmbed],
  );

  const audioSources = useMemo(() => {
    if (!episode) return [];
    const { audioPaths, audioPath } = episode.source;
    return audioPaths && audioPaths.length > 0 ? audioPaths : audioPath ? [audioPath] : [];
  }, [episode]);
  const hasAudio = audioSources.length > 0;
  const hasEmbed = embedCandidates.length > 0;
  const hasPlayer = hasAudio || hasEmbed;
  const canSeek = hasAudio || embedCandidates.some((c) => c.platform === "youtube"); // only audio & YouTube support programmatic seek

  // Render one embed candidate. In audio mode the audio element is the seek
  // timeline, so embeds render passively (no player handle); without audio,
  // a YouTube embed drives seek/transcript sync via its own handle instead.
  const renderEmbed = (c: typeof embedCandidates[number] | null, interactive: boolean, key?: string) => {
    if (!c) return null;
    if (c.platform === "youtube") {
      return interactive
        ? <YouTubePlayer key={key ?? c.id} videoId={c.id} thumbnailUrl={c.thumbnailUrl} autoActivate={ytAutoActivate} onReady={handlePlayerReady} onTimeUpdate={setCurrentTime} />
        : <YouTubePlayer key={key ?? c.id} videoId={c.id} thumbnailUrl={c.thumbnailUrl} />;
    }
    if (c.platform === "bilibili") return <BilibiliPlayer key={key ?? c.id} bvid={c.id} />;
    return <XTweetEmbed key={key ?? c.id} tweetId={c.id} url={c.url} />;
  };

  // Player block sticks on the three long-content tabs. Hoisted so the sticky
  // styling, the compact context bar offset and the TOC scroll-margin all use
  // the same truth.
  const stickyPlayer = hasAudio && (activeTab === "Article" || activeTab === "Chapters" || activeTab === "Transcript");

  // Compact context bar: once the user scrolls past the title/actions header,
  // keep a truncated title + core actions + back-to-top pinned at the top.
  const [showContextBar, setShowContextBar] = useState(false);
  useEffect(() => {
    const onScroll = () => setShowContextBar(window.scrollY > 240);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const translationLangs = useMemo(() => {
    if (!episode?.transcript?.translations) return [];
    return Object.keys(episode.transcript.translations);
  }, [episode]);

  if (loading) return <div className="min-h-screen flex items-center justify-center text-zinc-400">Loading...</div>;
  if (error === "pending_approval") {
    return (
      <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center px-4">
        <div className="text-center">
          <p className="text-4xl mb-4">🎙️</p>
          <p className="text-zinc-600 dark:text-zinc-300 text-lg">账号正在等待管理员批准</p>
          <p className="text-zinc-400 text-sm mt-2">批准后才能打开这一期。</p>
          <Link href="/" className="inline-block mt-6 text-sm text-blue-600 hover:underline">返回首页</Link>
        </div>
      </div>
    );
  }
  if (error) return <div className="min-h-screen flex items-center justify-center text-red-500">{error}</div>;
  if (!episode) return null;

  const icon = platformIcons[episode.source.platform] || platformIcons.default;
  const publishDate = formatDate(episode.source.publishedAt);
  const shownotesText = episode.shownotes || episode.source.description || "";

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950">
      {/* Header */}
      <header className="border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
        <div className="max-w-5xl mx-auto px-4 py-4">
          <div className="flex items-center justify-between gap-2 mb-2">
            <Link href="/" className="text-sm text-blue-600 hover:underline inline-block">← Back</Link>
            <div className="flex items-center gap-2 flex-wrap">
              {/* Personal Read Status Toggle (Any approved user) */}
              <button
                onClick={handleToggleRead}
                className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors ${
                  episode.isRead
                    ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800"
                    : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-blue-400"
                }`}
                title="个人已读状态（仅对你自己生效）"
              >
                {episode.isRead ? "✓ 已读 (个人)" : "○ 标为已读"}
              </button>

              {/* Personal Favorite Toggle (Any approved user) */}
              <button
                onClick={handleToggleFavorite}
                className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors ${
                  episode.isFavorite
                    ? "bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800"
                    : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-amber-400"
                }`}
                title="个人收藏（仅对你自己生效）"
              >
                {episode.isFavorite ? "★ 已收藏" : "☆ 收藏"}
              </button>

              {canEdit && (
                <button
                  onClick={() => setEditingMeta((v) => !v)}
                  className="px-2.5 py-1 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 transition-colors"
                >
                  ✏️ {editingMeta ? "收起设置" : "标签 / 合集 / 权限"}
                </button>
              )}

              {canDelete && (
                <button
                  onClick={handleDeleteEpisode}
                  className="px-2.5 py-1 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-900/50 text-red-600 dark:text-red-400 transition-colors"
                >
                  🗑️ 删除
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100 mt-1">{episode.source.title}</h1>
            {episode.visibility === "private" ? (
              <span className="mt-1 px-2 py-0.5 text-xs font-medium rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">
                🔒 私密视频 (仅自己与管理员可见)
              </span>
            ) : (
              <span className="mt-1 px-2 py-0.5 text-xs rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-500">
                🌐 公开
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-1.5 text-sm text-zinc-500 flex-wrap">
            <span>{icon} {episode.source.platform}</span>
            {episode.source.author && <><span>·</span><span>{episode.source.author}</span></>}
            {episode.source.podcastName && episode.source.podcastName !== episode.source.author && <><span>·</span><span>📻 {episode.source.podcastName}</span></>}
            {publishDate && <><span>·</span><span title="原发布时间">🗓️ 原发 {publishDate}</span></>}
            <span>·</span><span>{formatDuration(episode.source.duration)}</span>
            {episode.source.language && <><span>·</span><span>🌐 {episode.source.language.toUpperCase()}</span></>}
            {episode.processing.llmModel && <><span>·</span><span>🤖 {episode.processing.llmModel}</span></>}
            {episode.collectionId && (() => {
              const col = collections.find((c) => c.id === episode.collectionId);
              return col ? (
                <span className="px-2 py-0.5 text-xs rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800">
                  📁 {col.name}
                </span>
              ) : null;
            })()}
            {episode.tags.length > 0 && episode.tags.map((t) => (
              <span key={t} title="共享标签" className="px-2 py-0.5 text-xs rounded-full bg-zinc-100 dark:bg-zinc-800">{t}</span>
            ))}
            {episode.myTags.map((t) => (
              <span
                key={`my-${t}`}
                title={`我的标签：${t}（点击移除）`}
                className="inline-flex items-center gap-0.5 pl-2 pr-1 py-0.5 text-xs rounded-full bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-300 border border-blue-200 dark:border-blue-900"
              >
                {t}
                <button
                  aria-label={`移除个人标签 ${t}`}
                  onClick={() => handleSaveMyTags(episode.myTags.filter((x) => x !== t))}
                  className="w-3.5 h-3.5 flex items-center justify-center rounded-full text-blue-400 hover:bg-blue-200 dark:hover:bg-blue-800 leading-none"
                >
                  ×
                </button>
              </span>
            ))}
            <span className="inline-flex items-center gap-1">
              <input
                type="text"
                value={myTagInput}
                onChange={(e) => setMyTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && myTagInput.trim()) {
                    const next = Array.from(new Set([...episode.myTags, myTagInput.trim()]));
                    handleSaveMyTags(next);
                    setMyTagInput("");
                  }
                }}
                placeholder="+ 我的标签"
                className="w-24 px-2 py-0.5 text-xs rounded-full border border-dashed border-zinc-300 dark:border-zinc-600 bg-transparent text-zinc-600 dark:text-zinc-300 outline-none focus:border-blue-400 focus:w-32 transition-all"
              />
            </span>
            <a href={episode.source.url} target="_blank" rel="noopener" className="text-blue-500 hover:underline ml-1">Source ↗</a>
            {(episode.altSources ?? []).map((s) => (
              <a key={s.url} href={s.url} target="_blank" rel="noopener" title={s.title || s.url} className="text-blue-500 hover:underline ml-1">
                {platformIcons[s.platform] ?? platformIcons.default} {s.platform} ↗
              </a>
            ))}
            <span className="text-zinc-300 dark:text-zinc-600">|</span>
            <a href={getExportUrl(id, "markdown")} className="text-blue-500 hover:underline text-xs">📝 MD</a>
            <a href={getExportUrl(id, "srt")} className="text-blue-500 hover:underline text-xs">📄 SRT</a>
            <a href={getExportUrl(id, "json")} className="text-blue-500 hover:underline text-xs">📦 JSON</a>
            <a href={getExportUrl(id, "notion")} className="text-blue-500 hover:underline text-xs">📓 Notion</a>
            <a href={getExportUrl(id, "obsidian")} className="text-blue-500 hover:underline text-xs">🗄️ Obsidian</a>
          </div>

          {/* Original platform description / show notes — collapsed by default */}
          {shownotesText && (
            <details className="mt-3 text-sm">
              <summary className="text-zinc-500 dark:text-zinc-400 cursor-pointer hover:text-zinc-700 dark:hover:text-zinc-200 select-none">
                📄 原始简介 / Show Notes
              </summary>
              <div className="mt-2 p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200 dark:border-zinc-700 text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed whitespace-pre-wrap max-h-96 overflow-y-auto">
                {shownotesText}
              </div>
            </details>
          )}

          {/* Podcast-level Tags / Collection / Visibility Editor (Requires can_edit) */}
          {canEdit && editingMeta && (
            <div className="mt-4 p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200 dark:border-zinc-700 space-y-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-700 dark:text-zinc-300 w-24">🏷️ 节目精签:</span>
                {episode.tags.map((t) => (
                  <span key={t} className="inline-flex items-center gap-1 px-2.5 py-0.5 text-xs rounded-full bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700">
                    {t}
                    <button
                      disabled={metaSaving}
                      onClick={() => handleRemoveTag(t)}
                      className="text-zinc-400 hover:text-red-500"
                    >
                      ×
                    </button>
                  </span>
                ))}
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    placeholder="新增标签..."
                    value={newTagInput}
                    onChange={(e) => setNewTagInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleAddTag()}
                    className="px-2.5 py-1 text-xs rounded-lg border border-zinc-300 dark:border-zinc-600 bg-white dark:bg-zinc-900 outline-none"
                  />
                  <button
                    disabled={metaSaving || !newTagInput.trim()}
                    onClick={handleAddTag}
                    className="px-2.5 py-1 text-xs rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    添加
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-700 dark:text-zinc-300 w-24">📁 所属合集:</span>
                <select
                  value={episode.collectionId || ""}
                  onChange={(e) => handleChangeCollection(e.target.value)}
                  disabled={metaSaving}
                  className="px-2.5 py-1 text-xs rounded-lg border border-zinc-300 dark:border-zinc-600 bg-white dark:bg-zinc-900"
                >
                  <option value="">（无合集）</option>
                  {collections.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    placeholder="新建合集名称..."
                    value={newCollectionName}
                    onChange={(e) => setNewCollectionName(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleCreateCollection()}
                    className="px-2.5 py-1 text-xs rounded-lg border border-zinc-300 dark:border-zinc-600 bg-white dark:bg-zinc-900 outline-none"
                  />
                  <button
                    disabled={metaSaving || !newCollectionName.trim()}
                    onClick={handleCreateCollection}
                    className="px-2.5 py-1 text-xs rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    新建并归入
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-700 dark:text-zinc-300 w-24">🔐 可见性:</span>
                <button
                  disabled={metaSaving || episode.visibility !== "private"}
                  onClick={() => handleToggleVisibility("public")}
                  className={`px-2.5 py-1 text-xs rounded-lg border ${
                    episode.visibility !== "private"
                      ? "bg-blue-600 text-white border-blue-600"
                      : "bg-white dark:bg-zinc-900 border-zinc-300 dark:border-zinc-600"
                  }`}
                >
                  🌐 公开 (所有人可见)
                </button>
                <button
                  disabled={metaSaving || episode.visibility === "private" || !canPublishPrivate}
                  onClick={() => handleToggleVisibility("private")}
                  className={`px-2.5 py-1 text-xs rounded-lg border ${
                    episode.visibility === "private"
                      ? "bg-amber-600 text-white border-amber-600"
                      : "bg-white dark:bg-zinc-900 border-zinc-300 dark:border-zinc-600 disabled:opacity-50"
                  }`}
                  title={!canPublishPrivate ? "需要管理员授予「发布私密视频」权限" : ""}
                >
                  🔒 私密 (仅自己可见){!canPublishPrivate ? " — 需授权" : ""}
                </button>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* Compact context bar — title + core actions + back-to-top once the
          real header has scrolled away. Sticky blocks below offset by its
          height (top-11 = 2.75rem = 44px) so nothing overlaps. */}
      {episode && showContextBar && (
        <div className="fixed top-0 inset-x-0 z-30 h-11 bg-white/95 dark:bg-zinc-900/95 backdrop-blur border-b border-zinc-200 dark:border-zinc-800 shadow-sm">
          <div className="max-w-5xl mx-auto px-4 h-full flex items-center gap-2">
            <Link href="/" className="shrink-0 text-sm text-blue-600 hover:underline" title="返回列表">←</Link>
            <span className="flex-1 min-w-0 truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100" title={episode.source.title}>
              {episode.source.title}
            </span>
            <button
              onClick={handleToggleFavorite}
              className={`shrink-0 px-2 py-1 text-xs font-medium rounded-lg border transition-colors ${
                episode.isFavorite
                  ? "bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800"
                  : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-amber-400"
              }`}
              title={episode.isFavorite ? "取消收藏" : "收藏"}
            >
              {episode.isFavorite ? "★" : "☆"}
            </button>
            <button
              onClick={handleToggleRead}
              className={`shrink-0 px-2 py-1 text-xs font-medium rounded-lg border transition-colors ${
                episode.isRead
                  ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800"
                  : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-blue-400"
              }`}
              title={episode.isRead ? "标为未读" : "标为已读"}
            >
              {episode.isRead ? "✓ 已读" : "○ 未读"}
            </button>
            <button
              onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
              className="shrink-0 px-2.5 py-1 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
              title="回到顶部"
            >
              ↑ 顶部
            </button>
          </div>
        </div>
      )}

      {/* Single-column layout — player on top, content below */}
      <div className="max-w-5xl mx-auto px-4 py-6 space-y-6">
        {(() => {
          return (
            <>
              {/* Persistent player block — ONE instance for all tabs so playback
                  and progress survive tab switches; only styling goes sticky. */}
              {hasAudio && (
                <div
                  className={`space-y-2 ${
                    stickyPlayer
                      ? `sticky ${showContextBar ? "top-11" : "top-0"} z-20 bg-zinc-50 dark:bg-zinc-950 -mx-4 px-4 pt-2 pb-1 shadow-sm`
                      : "-mx-4 px-4 pb-1"
                  }`}
                >
                  <AudioPlayer sources={audioSources} onReady={handlePlayerReady} onTimeUpdate={setCurrentTime} onPlaybackFinished={hasAudio ? handlePlaybackFinished : undefined} autoPlay={autoQueueStart} />
                  {hasAudio && (
                    <div className="flex items-center justify-end gap-2 pb-1">
                      <button
                        onClick={() => {
                          const next = !autoQueue;
                          setAutoQueue(next);
                          try { localStorage.setItem("lp-autoplay-next", next ? "1" : "0"); } catch {}
                        }}
                        className={`text-xs px-2 py-1 rounded-lg border transition-colors ${autoQueue ? "bg-blue-600 text-white border-blue-600" : "border-zinc-300 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:border-blue-400"}`}
                        title="播完本集后自动播放收藏夹中的下一集"
                      >
                        {autoQueue ? "⏭ 连播收藏夹：开" : "⏭ 连播收藏夹：关"}
                      </button>
                    </div>
                  )}
                  {stickyPlayer && (
                    <div className="flex gap-1 overflow-x-auto bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-1">
                      {TABS.map((tab) => (
                        <button key={tab} onClick={() => setActiveTab(tab)} className={`px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap transition-colors ${activeTab === tab ? "bg-blue-600 text-white shadow-sm" : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>
                          {tab}
                        </button>
                      ))}
                    </div>
                  )}
                  {hasEmbed && embedCandidates.length > 1 && (
                    <>
                      {/* Multi-source episode: the preferred embed (per
                          embedPreference / X-first default) renders expanded
                          under the audio timeline; the rest stay collapsed. */}
                      {renderEmbed(preferredEmbed, false, "preferred")}
                      {otherEmbeds.length > 0 && (
                        <details className="text-sm">
                          <summary className="text-zinc-400 cursor-pointer hover:text-zinc-600">其他来源嵌入</summary>
                          <div className="mt-2">
                            {otherEmbeds.map((c) => renderEmbed(c, false))}
                          </div>
                        </details>
                      )}
                    </>
                  )}
                  {hasEmbed && embedCandidates.length === 1 && (
                    <details className="text-sm">
                      <summary className="text-zinc-400 cursor-pointer hover:text-zinc-600">Show original embed</summary>
                      <div className="mt-2">
                        {renderEmbed(preferredEmbed, false, "single")}
                      </div>
                    </details>
                  )}
                </div>
              )}

              {/* Embed-only players (no audio uploaded) — preferred embed first */}
              {!hasAudio && hasEmbed && (
                <div className="space-y-3">
                  {preferredEmbed && renderEmbed(preferredEmbed, true, "preferred")}
                  {otherEmbeds.map((c) => renderEmbed(c, true))}
                </div>
              )}

              {/* Tab bar — standalone sticky when player block isn't sticky */}
              {!stickyPlayer && (
                <div className={`sticky ${showContextBar ? "top-11" : "top-0"} z-10 bg-zinc-50 dark:bg-zinc-950 pb-1 -mx-4 px-4`}>
                  <div className="flex gap-1 overflow-x-auto bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-1">
                    {TABS.map((tab) => (
                      <button key={tab} onClick={() => setActiveTab(tab)} className={`px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap transition-colors ${activeTab === tab ? "bg-blue-600 text-white shadow-sm" : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>
                        {tab}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          );
        })()}

        {/* Tab Content — children pick up --scroll-mt so in-page jumps
            (chapter TOC) land below the sticky player/tab bar instead of
            behind it. stickyPlayer block ≈152px; tab bar only ≈56px; the
            compact context bar adds 44px when visible. */}
        <div
          style={
            {
              "--scroll-mt": `${(stickyPlayer ? 152 : 56) + (showContextBar ? 44 : 0)}px`,
            } as React.CSSProperties
          }
        >
          {activeTab === "Summary" && <SummaryTab episode={episode} />}
          {activeTab === "Article" && (
            <ArticleTab
              episode={episode}
              episodeId={id}
              seekTo={seekTo}
              canSeek={canSeek}
              onArticleUpdated={(art) => setEpisode((prev) => (prev ? { ...prev, article: art } : prev))}
            />
          )}
          {activeTab === "Chapters" && <ChaptersTab episode={episode} episodeId={id} currentTime={currentTime} seekTo={seekTo} canSeek={canSeek} deepReads={deepReads} setDeepReads={setDeepReads} onAskChapter={(i, title) => startAnchoredChat({ type: "chapter", chapterIndex: i }, `关于「${title}」这一章：`)} />}
          {activeTab === "Mindmap" && <MindmapTab episode={episode} />}
          {activeTab === "Transcript" && <TranscriptTab episode={episode} translationLangs={translationLangs} currentTime={currentTime} seekTo={seekTo} canSeek={canSeek} />}
          {activeTab === "Keywords" && <KeywordsTab episode={episode} />}
          {activeTab === "Highlights" && <HighlightsTab episode={episode} seekTo={seekTo} canSeek={canSeek} />}
          {activeTab === "Q&A" && <QATab episode={episode} />}
          {activeTab === "Chat" && (
            <ChatTab
              episodeId={id}
              episode={episode}
              seekTo={canSeek ? seekTo : undefined}
              pendingAnchor={pendingAnchorChat}
              onPendingAnchorConsumed={() => setPendingAnchorChat(null)}
            />
          )}
        </div>
      </div>

      {/* Floating 💬 over text selections in Article/Chapters/Transcript */}
      {askSel && (
        <button
          onMouseDown={(e) => e.preventDefault()} // keep the selection alive
          onClick={() => {
            startAnchoredChat(
              { type: "quote", text: askSel.text, timeStart: askSel.timeStart },
              `「${askSel.text.slice(0, 80)}${askSel.text.length > 80 ? "…" : ""}」\n\n关于这段内容：`
            );
            setAskSel(null);
            window.getSelection()?.removeAllRanges();
          }}
          style={{ left: Math.min(askSel.x, window.innerWidth - 140), top: Math.max(askSel.y - 44, 8) }}
          className="fixed z-50 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white shadow-lg"
        >
          💬 Ask AI
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

function SummaryTab({ episode }: { episode: Episode }) {
  if (!episode.summary) return <EmptyState text="No summary available" />;
  const s = episode.summary;
  return (
    <div className="space-y-6">
      <div className="p-5 rounded-xl bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950/50 dark:to-indigo-950/50 border border-blue-100 dark:border-blue-900">
        <p className="text-lg font-semibold text-blue-900 dark:text-blue-100">{s.oneLiner}</p>
      </div>
      <div className="prose dark:prose-invert max-w-none"><p className="text-zinc-700 dark:text-zinc-300 leading-relaxed whitespace-pre-wrap">{s.abstract}</p></div>
      {s.keyTakeaways.length > 0 && (
        <section className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-5">
          <h3 className="font-semibold text-zinc-900 dark:text-zinc-100 mb-3 flex items-center gap-2"><span className="w-7 h-7 rounded-lg bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center text-sm">💡</span>Key Takeaways</h3>
          <ul className="space-y-2.5">{s.keyTakeaways.map((t, i) => (<li key={i} className="flex gap-3 text-zinc-700 dark:text-zinc-300"><span className="shrink-0 w-6 h-6 rounded-full bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center text-xs font-bold">{i + 1}</span><span>{t}</span></li>))}</ul>
        </section>
      )}
      {s.thinkingQuestions.length > 0 && (
        <section className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-5">
          <h3 className="font-semibold text-zinc-900 dark:text-zinc-100 mb-3 flex items-center gap-2"><span className="w-7 h-7 rounded-lg bg-purple-100 dark:bg-purple-900/30 flex items-center justify-center text-sm">🤔</span>Thinking Questions</h3>
          <ul className="space-y-2">{s.thinkingQuestions.map((q, i) => (<li key={i} className="p-3 rounded-lg bg-purple-50 dark:bg-purple-950/30 text-zinc-700 dark:text-zinc-300 text-sm">{q}</li>))}</ul>
        </section>
      )}
      {s.glossary.length > 0 && (
        <section className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-5">
          <h3 className="font-semibold text-zinc-900 dark:text-zinc-100 mb-3 flex items-center gap-2"><span className="w-7 h-7 rounded-lg bg-green-100 dark:bg-green-900/30 flex items-center justify-center text-sm">📖</span>Glossary</h3>
          <div className="grid gap-2 sm:grid-cols-2">{s.glossary.map((g) => (<div key={g.term} className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800/50"><span className="font-semibold text-zinc-900 dark:text-zinc-100 text-sm">{g.term}</span><p className="text-zinc-500 text-sm mt-0.5">{g.definition}</p></div>))}</div>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Article (YouMind v54 "Read-and-Done" Long-Form Article)
// ---------------------------------------------------------------------------

function ArticleTab({
  episode,
  episodeId,
  seekTo,
  canSeek,
  onArticleUpdated,
}: {
  episode: Episode;
  episodeId: string;
  seekTo: (t: number) => void;
  canSeek: boolean;
  onArticleUpdated: (article: Article) => void;
}) {
  const [lang, setLang] = useState(episode.article?.lang || "zh");
  const [focus, setFocus] = useState(episode.article?.focus || "");
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const article = episode.article;

  const handleGenerate = async (regenerate = false) => {
    setGenerating(true);
    setError(null);
    try {
      const res = await requestEpisodeArticle(episodeId, {
        lang,
        focus: focus.trim() || undefined,
        regenerate,
      });
      onArticleUpdated(res.article);
    } catch (e: any) {
      setError(e.message || "Failed to generate article");
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async () => {
    if (!article) return;
    const md = `# ${article.title}\n\n${article.content}`;
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };

  return (
    <div className="space-y-4">
      {/* Control bar */}
      <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <select
          value={lang}
          onChange={(e) => setLang(e.target.value)}
          disabled={generating}
          className="px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-blue-500 outline-none"
        >
          {DEEP_READ_LANGS.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>

        <input
          type="text"
          value={focus}
          onChange={(e) => setFocus(e.target.value)}
          disabled={generating}
          placeholder="可选：输入文章侧重点（如：重点剖析 AI Agent 架构演进与工程案例）..."
          className="flex-1 px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/60 text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-blue-500 outline-none placeholder:text-zinc-400"
        />

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => handleGenerate(!!article)}
            disabled={generating}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors disabled:opacity-50"
          >
            {generating ? "⏳ 正在撰写深度长文..." : article ? "🔄 重新生成长文" : "✨ 生成「读完就够」深度长文"}
          </button>
          {article && (
            <button
              onClick={handleCopy}
              className="px-3 py-2 text-xs font-medium rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
            >
              {copied ? "✓ 已复制" : "📋 复制 Markdown"}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-sm text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {article ? (
        <article className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-6 sm:p-8">
          <header className="border-b border-zinc-100 dark:border-zinc-800 pb-4 mb-6">
            <h2 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100 leading-snug">
              {article.title}
            </h2>
            <div className="flex items-center gap-3 mt-2 text-xs text-zinc-400 flex-wrap">
              <span>📖 独立深度长文（Read-and-Done）</span>
              {article.focus && <span>· 🎯 侧重：{article.focus}</span>}
              {canSeek && <span>· 💡 点击文中 `[MM:SS]` 时间戳可直接跳转音视频进度</span>}
            </div>
          </header>

          <div className="prose prose-zinc dark:prose-invert max-w-none prose-headings:mt-6 prose-headings:mb-3 prose-p:my-3 prose-p:leading-relaxed prose-blockquote:border-blue-500 prose-blockquote:bg-blue-50/40 dark:prose-blockquote:bg-blue-950/20 prose-blockquote:py-1 prose-blockquote:px-4 prose-blockquote:rounded-r-lg">
            <TimestampMarkdown content={article.content} seekTo={seekTo} canSeek={canSeek} />
          </div>
        </article>
      ) : (
        !generating && (
          <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-10 text-center space-y-3">
            <div className="text-3xl">✍️</div>
            <h3 className="text-base font-semibold text-zinc-800 dark:text-zinc-200">
              将本集转化为「读完就够」的独立深度长文
            </h3>
            <p className="text-sm text-zinc-500 max-w-xl mx-auto leading-relaxed">
              遵循具体画面开场、还原讲者思考推理链、1:1 保留核心案例细节、术语原词锚定、三段式原话金句与书影音延伸清单。生成后点击文中时间戳即可直达对应原片位置。
            </p>
          </div>
        )
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Chapters — deep read state comes from parent
// ---------------------------------------------------------------------------

const DEEP_READ_LANGS = [
  { code: "zh", label: "中文" },
  { code: "en", label: "English" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
  { code: "es", label: "Español" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
];

function ChaptersTab({ episode, episodeId, currentTime, seekTo, canSeek, deepReads, setDeepReads, onAskChapter }: {
  episode: Episode; episodeId: string; currentTime: number; seekTo: (t: number) => void; canSeek: boolean;
  deepReads: DeepReadState; setDeepReads: React.Dispatch<React.SetStateAction<DeepReadState>>;
  onAskChapter?: (chapterIndex: number, title: string) => void;
}) {
  const [batch, setBatch] = useState<BatchStatus | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [deepReadLang, setDeepReadLang] = useState("zh");

  // Mirror deepReads so the polling closure always reads fresh "have" indexes.
  const deepReadsRef = useRef(deepReads);
  useEffect(() => { deepReadsRef.current = deepReads; }, [deepReads]);

  // ---- Batch status polling ---------------------------------------------------
  //
  // The loop is *self-scheduling*: the next request is only armed after the
  // previous one settled. The old `setInterval(poll, 2500)` fired regardless of
  // whether the previous request had come back, so a slow API accumulated
  // overlapping requests. The browser caps 6 concurrent connections per origin
  // over HTTP/1.1, so the pile-up starved every later request — including the
  // poll itself — and the progress bar froze while the server kept working.
  //
  // A transient failure now backs off and retries. It never kills the loop and
  // it never wipes the last known progress off the screen; the UI shows a
  // "reconnecting" hint instead.
  const POLL_INTERVAL_MS = 2500;
  const POLL_TIMEOUT_MS = 15000;
  const POLL_MAX_BACKOFF_MS = 15000;

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollInFlightRef = useRef(false);
  const wantPollRef = useRef(false);
  const pollSeqRef = useRef(0);
  const appliedSeqRef = useRef(0);
  const backoffRef = useRef(0);
  const idleSeenRef = useRef(0);
  const runPollRef = useRef<(() => void) | null>(null);

  const runPoll = useCallback(async () => {
    if (pollInFlightRef.current) return; // never overlap requests
    pollInFlightRef.current = true;
    const seq = ++pollSeqRef.current;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), POLL_TIMEOUT_MS);
    try {
      // `have` = chapters the client already holds *content* for. Chapters that
      // are still loading (or failed) must NOT be claimed, or the server stops
      // shipping their content and the page only catches up after a reload.
      const have = Object.keys(deepReadsRef.current)
        .filter((k) => deepReadsRef.current[Number(k)]?.content)
        .map(Number);
      const s = await getBatchDeepReadStatus(episodeId, have, controller.signal);
      clearTimeout(timeoutId);
      if (seq < appliedSeqRef.current) return; // a newer response already landed
      appliedSeqRef.current = seq;
      backoffRef.current = 0;
      setPollError(null);
      setBatch(s);
      // Apply newly completed deep reads straight from the status delta —
      // no full-episode refetch (that was a multi-MB download per chapter).
      if (s.deepReads?.length) {
        setDeepReads((p) => {
          const next = { ...p };
          for (const d of s.deepReads!) next[d.idx] = { loading: false, content: d.content, collapsed: false };
          return next;
        });
      }
      if (s.status === "complete" || s.status === "cancelled") {
        wantPollRef.current = false;
        idleSeenRef.current = 0;
      } else if (s.status === "idle") {
        // "idle" is ambiguous: it means both "no batch" and "the batch task is
        // gone". A poll issued *before* the batch was created also answers
        // "idle", so only give up after two consecutive idles.
        idleSeenRef.current += 1;
        if (idleSeenRef.current >= 2) wantPollRef.current = false;
      } else {
        idleSeenRef.current = 0;
        wantPollRef.current = true; // running/started/cancelling — keep following
      }
    } catch (e: any) {
      clearTimeout(timeoutId);
      if (seq < appliedSeqRef.current) return;
      appliedSeqRef.current = seq;
      // Keep the last known state on screen; a blip must not wipe the UI.
      backoffRef.current = Math.min(
        backoffRef.current ? backoffRef.current * 2 : 1000,
        POLL_MAX_BACKOFF_MS,
      );
      setPollError(
        e?.name === "AbortError"
          ? "连接超时，正在重连…"
          : `连接中断，正在重连…（${e?.message || "network error"}）`,
      );
    } finally {
      pollInFlightRef.current = false;
      if (wantPollRef.current) {
        if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
        pollTimerRef.current = setTimeout(
          () => runPollRef.current?.(),
          POLL_INTERVAL_MS + backoffRef.current,
        );
      }
    }
  }, [episodeId, setDeepReads]);

  useEffect(() => { runPollRef.current = () => { void runPoll(); }; }, [runPoll]);

  // Follow an already running batch (e.g. the page was opened mid-generation).
  const startPolling = useCallback(() => {
    wantPollRef.current = true;
    idleSeenRef.current = 0;
    if (pollTimerRef.current) { clearTimeout(pollTimerRef.current); pollTimerRef.current = null; }
    if (!pollInFlightRef.current) runPollRef.current?.();
  }, []);

  useEffect(() => {
    // One probe on mount. If a batch is running the server says so and the
    // loop keeps itself alive from there on.
    runPollRef.current?.();
    return () => {
      wantPollRef.current = false;
      if (pollTimerRef.current) { clearTimeout(pollTimerRef.current); pollTimerRef.current = null; }
    };
  }, [episodeId]);

  if (episode.chapters.length === 0) return <EmptyState text="No chapters available" />;
  const totalDuration = episode.source.duration || episode.chapters.at(-1)?.endTime || 1;

  const pendingCount = episode.chapters.filter((_, i) => !deepReads[i]?.content).length;
  // "started" counts as running so the progress UI appears the moment the
  // POST resolves instead of after the first poll (the old multi-second blank).
  const batchRunning = batch?.status === "started" || batch?.status === "running" || batch?.status === "cancelling";

  const handleBatchStart = async () => {
    setStarting(true);
    try {
      const res = await startBatchDeepRead(episodeId, deepReadLang);
      setBatch(res);
      if (res.status === "started" || res.status === "running") startPolling();
    } catch (e: any) {
      if (e.message?.includes("batch already running")) startPolling();
    } finally {
      setStarting(false);
    }
  };

  const handleBatchCancel = async () => {
    try { const res = await cancelBatchDeepRead(episodeId); setBatch(res); } catch {}
  };

  const handleDeepRead = async (idx: number, regenerate = false) => {
    // Toggle collapse if content exists and not regenerating
    if (!regenerate && deepReads[idx]?.content) {
      setDeepReads((p) => ({ ...p, [idx]: { ...p[idx], collapsed: !p[idx].collapsed } }));
      return;
    }
    setDeepReads((p) => ({ ...p, [idx]: { loading: true } }));
    try {
      const result = await requestChapterDeepRead(episodeId, idx, { lang: deepReadLang, regenerate });
      setDeepReads((p) => ({ ...p, [idx]: { loading: false, content: result.content, collapsed: false } }));
    } catch (e: any) {
      setDeepReads((p) => ({ ...p, [idx]: { loading: false, error: e.message } }));
    }
  };

  const expandedCount = Object.values(deepReads).filter((d) => d.content && !d.collapsed).length;
  const withContentCount = Object.values(deepReads).filter((d) => d.content).length;

  const collapseAll = () => setDeepReads((p) => {
    const next = { ...p };
    for (const k in next) if (next[k].content) next[k] = { ...next[k], collapsed: true };
    return next;
  });
  const expandAll = () => setDeepReads((p) => {
    const next = { ...p };
    for (const k in next) if (next[k].content) next[k] = { ...next[k], collapsed: false };
    return next;
  });

  // Track which chapter is in viewport for TOC highlight
  const [visibleChapter, setVisibleChapter] = useState(0);
  const chapterRefs = useRef<(HTMLDivElement | null)[]>([]);
  // Whole-card seek guard: mousedown position, to distinguish a click from a drag-selection.
  const chapterMouseDownRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const idx = Number(entry.target.getAttribute("data-ch-idx"));
          if (!isNaN(idx)) setVisibleChapter(idx);
        }
      }
    }, { rootMargin: "-20% 0px -60% 0px" });
    chapterRefs.current.forEach((el) => { if (el) observer.observe(el); });
    return () => observer.disconnect();
  }, [episode.chapters.length]);

  const scrollToChapter = (idx: number) => {
    chapterRefs.current[idx]?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="relative">
      {/* Floating TOC sidebar — visible on xl screens */}
      {episode.chapters.length > 3 && (
        <nav className="hidden xl:block fixed right-4 top-1/3 w-56 max-h-[50vh] overflow-y-auto z-30 bg-white/90 dark:bg-zinc-900/90 backdrop-blur-sm rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-lg p-3 text-xs">
          <div className="font-semibold text-zinc-500 dark:text-zinc-400 mb-2 uppercase tracking-wider text-[10px]">Chapters</div>
          {episode.chapters.map((ch, i) => {
            const dr = deepReads[i];
            const isCurrent = visibleChapter === i;
            // The chapter the batch worker is chewing on right now. Without this
            // the TOC stayed uniformly grey for the whole run: a chapter being
            // generated has no content yet, so it looked exactly like a chapter
            // nobody had started.
            const isGenerating = batchRunning && batch?.currentIdx === i && !dr?.content;
            return (
              <button key={i} onClick={() => scrollToChapter(i)} className={`w-full text-left px-2 py-1.5 rounded-lg flex items-start gap-2 transition-colors ${isCurrent ? "bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300" : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>
                <span className={`shrink-0 mt-1 w-2 h-2 rounded-full ${dr?.content ? "bg-purple-500" : dr?.loading || isGenerating ? "bg-amber-400 animate-pulse" : "bg-zinc-300 dark:bg-zinc-600"}`} />
                <span className="line-clamp-1">{ch.title}</span>
              </button>
            );
          })}
        </nav>
      )}

      <div className="space-y-4">
        {/* Language selector + Batch controls + Expand/Collapse */}
        <div className="flex items-center gap-3 flex-wrap">
          <select value={deepReadLang} onChange={(e) => setDeepReadLang(e.target.value)} className="px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-purple-500 outline-none">
            {DEEP_READ_LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
          {!batchRunning && pendingCount > 0 && (
            <button onClick={handleBatchStart} disabled={starting} className="px-4 py-2 text-sm font-medium rounded-lg bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-60 transition-colors">
              {starting ? "⏳ Starting..." : `📖 Deep Read All (${pendingCount} remaining)`}
            </button>
          )}
          {withContentCount > 0 && (
            <div className="flex gap-1 ml-auto">
              <button onClick={expandAll} disabled={expandedCount === withContentCount} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors disabled:opacity-30">
                ▼ Expand All
              </button>
              <button onClick={collapseAll} disabled={expandedCount === 0} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors disabled:opacity-30">
                ▲ Collapse All
              </button>
            </div>
          )}
          {batchRunning && (
            <>
              <div className="flex-1 min-w-[200px]">
                <div className="flex items-center gap-3">
                  <div className="flex-1 h-2.5 bg-zinc-200 dark:bg-zinc-700 rounded-full overflow-hidden">
                    <div className="h-full bg-purple-500 rounded-full transition-all duration-500" style={{ width: `${batch?.total ? ((batch.completed ?? 0) / batch.total) * 100 : 0}%` }} />
                  </div>
                  <span className="text-sm text-zinc-500 whitespace-nowrap">
                    {batch?.completed ?? 0}/{batch?.total ?? 0}
                    {(batch?.failed ?? 0) > 0 && <span className="text-red-400 ml-1">({batch?.failed} failed)</span>}
                  </span>
                </div>
                <div className="text-xs text-zinc-400 mt-1">
                  {batch?.status === "cancelling" ? "⏳ Cancelling..." : batch?.currentIdx != null ? `Processing chapter ${batch.currentIdx + 1}...` : "Starting..."}
                  {batch?.elapsedMs ? ` · ${Math.round(batch.elapsedMs / 1000)}s elapsed` : ""}
                  {pollError && <span className="text-amber-500 ml-2">⚠ {pollError}</span>}
                </div>
              </div>
              {batch?.status !== "cancelling" && (
                <button onClick={handleBatchCancel} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 hover:bg-red-200 dark:hover:bg-red-900/50 transition-colors">
                  ✕ Cancel
                </button>
              )}
            </>
          )}
          {batch?.status === "complete" && (
            <span className="text-sm text-green-600 dark:text-green-400">✓ All done — {batch.completed} chapters processed{(batch.failed ?? 0) > 0 ? `, ${batch.failed} failed` : ""}</span>
          )}
        </div>

        {canSeek && (
          <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-4">
            <div className="relative h-8 bg-zinc-100 dark:bg-zinc-800 rounded-full overflow-hidden">
              {episode.chapters.map((ch, i) => {
                const left = (ch.startTime / totalDuration) * 100;
                const width = ((ch.endTime - ch.startTime) / totalDuration) * 100;
                const isActive = currentTime >= ch.startTime && currentTime < ch.endTime;
                const colors = ["bg-blue-400", "bg-purple-400", "bg-teal-400", "bg-amber-400", "bg-rose-400", "bg-indigo-400", "bg-emerald-400", "bg-orange-400"];
                return <button key={i} onClick={() => seekTo(ch.startTime)} title={ch.title} className={`absolute top-0 h-full ${colors[i % colors.length]} ${isActive ? "opacity-100 ring-2 ring-blue-600 z-10" : "opacity-60 hover:opacity-80"} transition-opacity`} style={{ left: `${left}%`, width: `${Math.max(width, 0.5)}%` }} />;
              })}
              <div className="absolute top-0 w-0.5 h-full bg-red-500 z-20 pointer-events-none" style={{ left: `${(currentTime / totalDuration) * 100}%` }} />
            </div>
          </div>
        )}

        <div className="space-y-3">
          {episode.chapters.map((ch, i) => {
            const isActive = currentTime >= ch.startTime && currentTime < ch.endTime;
            const dr = deepReads[i];
            const isBatchProcessing = batchRunning && batch?.currentIdx === i;
            const isExpanded = dr?.content && !dr.collapsed;
            return (
              <div
                key={i}
                ref={(el) => { chapterRefs.current[i] = el; }}
                data-ch-idx={i}
                // Whole-card seek: after deep-read expands, the header strip is
                // only a small fraction of the card — make every non-interactive
                // spot jump to the chapter start. Guards keep inner buttons,
                // timestamp chips, links and text selection working as-is.
                onMouseDown={(e) => { chapterMouseDownRef.current = { x: e.clientX, y: e.clientY }; }}
                onClick={(e) => {
                  if (!canSeek) return;
                  const t = e.target as HTMLElement;
                  if (t.closest("button, a, input, textarea, select")) return;
                  if (window.getSelection()?.toString()) return;
                  const d = chapterMouseDownRef.current;
                  if (!d || Math.abs(d.x - e.clientX) + Math.abs(d.y - e.clientY) > 6) return;
                  seekTo(ch.startTime);
                }}
                title={canSeek ? `跳转到本章（${formatTimestamp(ch.startTime)}）` : undefined}
                className={`rounded-xl border transition-all scroll-mt-[var(--scroll-mt,5rem)] ${canSeek ? "cursor-pointer" : ""} ${isActive ? "bg-blue-50 dark:bg-blue-950/50 border-blue-300 dark:border-blue-800 shadow-sm" : "bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 hover:border-blue-300 dark:hover:border-blue-700"}`}
              >
                <div className="w-full text-left p-4">
                  <div className="flex items-start gap-3">
                    <div className="shrink-0 w-16 text-center">
                      <span className="font-mono text-sm text-blue-600 dark:text-blue-400">{formatTimestamp(ch.startTime)}</span>
                      <div className="text-xs text-zinc-400 mt-0.5">{formatDuration(ch.endTime - ch.startTime)}</div>
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className={`font-semibold ${isActive ? "text-blue-700 dark:text-blue-300" : "text-zinc-900 dark:text-zinc-100"}`}>{ch.title}</h3>
                      <p className="text-sm text-zinc-500 mt-1 line-clamp-2">{ch.summary}</p>
                    </div>
                    {ch.hasAds && <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">AD</span>}
                    {isBatchProcessing && <span className="text-xs px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 animate-pulse">Generating...</span>}
                  </div>
                </div>
                <div className="px-4 pb-3 flex items-center gap-2">
                  <button onClick={() => handleDeepRead(i)} disabled={dr?.loading || isBatchProcessing} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-400 hover:bg-purple-200 dark:hover:bg-purple-900/50 transition-colors disabled:opacity-50">
                    {dr?.loading || isBatchProcessing ? "⏳ Generating..." : dr?.content ? (dr.collapsed ? "📖 Expand" : "📖 Collapse") : "📖 Deep Read"}
                  </button>
                  {onAskChapter && (
                    <button
                      onClick={() => onAskChapter(i, ch.title)}
                      title={`就「${ch.title}」开启 AI 对话（带本章上下文）`}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 hover:bg-blue-200 dark:hover:bg-blue-900/50 transition-colors"
                    >
                      💬 Ask AI
                    </button>
                  )}
                  {dr?.content && !dr.loading && !isBatchProcessing && (
                    <button onClick={() => handleDeepRead(i, true)} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:bg-amber-100 dark:hover:bg-amber-900/30 hover:text-amber-700 dark:hover:text-amber-400 transition-colors">
                      🔄 Regenerate
                    </button>
                  )}
                </div>
                {isExpanded && (
                  <div className="px-4 pb-4 border-t border-zinc-100 dark:border-zinc-800 pt-3">
                    <div className="prose prose-sm dark:prose-invert max-w-none prose-headings:mt-4 prose-headings:mb-2 prose-p:my-2 prose-li:my-0.5 prose-blockquote:my-2 prose-table:my-3 prose-pre:my-2 prose-hr:my-4">
                      <TimestampMarkdown content={dr.content!} seekTo={seekTo} canSeek={canSeek} />
                    </div>
                  </div>
                )}
                {dr?.error && <div className="px-4 pb-4"><p className="text-sm text-red-500">{dr.error}</p></div>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function MindmapTab({ episode }: { episode: Episode }) {
  if (!episode.mindmap?.markdown) return <EmptyState text="No mindmap available" />;
  return (
    <div className="space-y-3">
      <MarkmapView markdown={episode.mindmap.markdown} />
      <details className="text-sm">
        <summary className="text-zinc-400 cursor-pointer hover:text-zinc-600">View Markdown Source</summary>
        <pre className="mt-2 p-4 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs overflow-x-auto whitespace-pre-wrap">{episode.mindmap.markdown}</pre>
      </details>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Transcript
// ---------------------------------------------------------------------------

function TranscriptTab({ episode, translationLangs, currentTime, seekTo, canSeek }: {
  episode: Episode; translationLangs: string[]; currentTime: number; seekTo: (t: number) => void; canSeek: boolean;
}) {
  const activeRef = useRef<HTMLDivElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedLang, setSelectedLang] = useState<string | "">("");

  useEffect(() => { if (autoScroll && activeRef.current) activeRef.current.scrollIntoView({ behavior: "smooth", block: "center" }); }, [currentTime, autoScroll]);

  if (!episode.transcript) return <EmptyState text="No transcript available" />;

  const langTranslations = selectedLang ? episode.transcript.translations[selectedLang] : undefined;
  const filtered = searchQuery.trim()
    ? episode.transcript.paragraphs.filter((p) => p.sentences.some((s) => s.text.toLowerCase().includes(searchQuery.toLowerCase())))
    : episode.transcript.paragraphs;

  const highlight = (text: string) => {
    if (!searchQuery.trim()) return text;
    const re = new RegExp(`(${searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
    return text.split(re).map((part, i) => re.test(part) ? <mark key={i} className="bg-yellow-200 dark:bg-yellow-800 rounded px-0.5">{part}</mark> : part);
  };

  const langNames: Record<string, string> = { zh: "中文", en: "English", ja: "日本語", ko: "한국어", es: "Español", fr: "Français", de: "Deutsch", pt: "Português", ru: "Русский", ar: "العربية" };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx={11} cy={11} r={8}/><path d="M21 21l-4.35-4.35"/></svg>
          <input type="text" placeholder="Search transcript..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-blue-500 outline-none placeholder:text-zinc-400" />
          {searchQuery && <button onClick={() => setSearchQuery("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"><svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button>}
        </div>
        {translationLangs.length > 0 && (
          <select value={selectedLang} onChange={(e) => setSelectedLang(e.target.value)} className="px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-2 focus:ring-blue-500 outline-none">
            <option value="">Original</option>
            {translationLangs.map((l) => <option key={l} value={l}>{langNames[l] || l}</option>)}
          </select>
        )}
        <span className="text-sm text-zinc-400">{searchQuery ? `${filtered.length} / ` : ""}{episode.transcript.paragraphs.length} paragraphs</span>
        <label className="flex items-center gap-2 text-sm text-zinc-500 cursor-pointer"><input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} className="rounded" />Auto-scroll</label>
      </div>
      <div className="space-y-1">
        {filtered.map((para) => {
          const startTime = para.sentences[0]?.words[0]?.start ?? 0;
          const endTime = para.sentences.at(-1)?.words.at(-1)?.end ?? 0;
          const isActive = currentTime >= startTime && currentTime <= endTime;
          return (
            <div key={para.id} ref={isActive ? activeRef : undefined} onClick={() => canSeek && seekTo(startTime)} className={`px-3 py-2 rounded-lg transition-all text-sm leading-relaxed ${canSeek ? "cursor-pointer" : ""} ${isActive ? "bg-blue-50 dark:bg-blue-950/60 border-l-[3px] border-blue-500 text-zinc-900 dark:text-zinc-100" : "hover:bg-zinc-100 dark:hover:bg-zinc-800/50 text-zinc-600 dark:text-zinc-400"}`}>
              <span className="font-mono text-xs text-blue-500 mr-2">{formatTimestamp(startTime)}</span>
              {para.speaker && <span className={`text-xs font-semibold mr-1.5 ${speakerColor(para.speaker)}`}>[{para.speaker}]</span>}
              {para.sentences.map((s, si) => {
                const sStart = s.words[0]?.start ?? 0;
                const sEnd = s.words.at(-1)?.end ?? 0;
                const isSentenceActive = isActive && currentTime >= sStart && currentTime <= sEnd;
                return (
                  <span
                    key={s.id || si}
                    data-time={sStart}
                    onClick={(e) => { if (canSeek) { e.stopPropagation(); seekTo(sStart); } }}
                    className={`sentence-span transition-colors duration-200 ${isSentenceActive ? "bg-blue-200/80 dark:bg-blue-700/50 text-blue-900 dark:text-blue-100 font-medium rounded px-0.5 py-px" : ""}`}
                  >
                    {si > 0 ? " " : ""}{highlight(s.text)}
                  </span>
                );
              })}
              {langTranslations && (
                <div className="mt-1 pl-12 text-xs text-zinc-400 dark:text-zinc-500 italic">
                  {para.sentences.map((s) => {
                    const tr = langTranslations[s.id];
                    if (!tr) return null;
                    const sStart = s.words[0]?.start ?? 0;
                    const sEnd = s.words.at(-1)?.end ?? 0;
                    const isSentenceActive = isActive && currentTime >= sStart && currentTime <= sEnd;
                    return <span key={s.id} className={isSentenceActive ? "text-blue-400 dark:text-blue-300 font-medium" : ""}>{tr.text} </span>;
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function KeywordsTab({ episode }: { episode: Episode }) {
  if (episode.keywords.length === 0) return <EmptyState text="No keywords available" />;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {episode.keywords.map((kw) => (<div key={kw.key} className="p-4 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 hover:shadow-md transition-shadow"><span className="text-base font-bold text-zinc-900 dark:text-zinc-100">{kw.key}</span>{kw.desc && <p className="mt-1.5 text-sm text-zinc-500 leading-relaxed">{kw.desc}</p>}</div>))}
    </div>
  );
}

function HighlightsTab({ episode, seekTo, canSeek }: { episode: Episode; seekTo: (t: number) => void; canSeek: boolean }) {
  const [poster, setPoster] = useState<PosterData | null>(null);
  if (episode.highlights.length === 0 && episode.clips.length === 0) return <EmptyState text="No highlights available" />;
  return (
    <div className="space-y-3">
      {episode.highlights.map((h, i) => (
        <div key={i} onClick={() => canSeek && seekTo(h.time)} className={`group flex gap-4 p-4 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 ${canSeek ? "cursor-pointer" : ""} hover:border-amber-300 dark:hover:border-amber-700 hover:shadow-sm transition-all`}>
          <div className="shrink-0"><span className="inline-block px-2 py-1 font-mono text-xs rounded-lg bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400">{formatTimestamp(h.time)}</span></div>
          <div className="flex-1 min-w-0"><p className="text-zinc-800 dark:text-zinc-200 font-medium">{h.content}</p>{h.note && <p className="mt-1 text-sm text-zinc-500 italic">{h.note}</p>}</div>
          <button
            title="生成分享海报"
            onClick={(e) => { e.stopPropagation(); setPoster({ text: h.content, time: h.time }); }}
            className="shrink-0 self-start opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-zinc-400 hover:text-amber-500"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-5 h-5"><path d="M4 12v8a2 2 0 002 2h12a2 2 0 002-2v-8" /><polyline points="16 6 12 2 8 6" /><line x1="12" y1="2" x2="12" y2="15" /></svg>
          </button>
        </div>
      ))}
      {episode.clips.length > 0 && (
        <>
          <p className="pt-2 text-sm font-semibold text-zinc-500">Clips</p>
          {episode.clips.map((c) => (
            <div key={c.id} onClick={() => canSeek && seekTo(c.clipStart)} className={`group flex gap-4 p-4 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 ${canSeek ? "cursor-pointer" : ""} hover:border-amber-300 dark:hover:border-amber-700 hover:shadow-sm transition-all`}>
              <div className="shrink-0"><span className="inline-block px-2 py-1 font-mono text-xs rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400">{formatTimestamp(c.clipStart)}–{formatTimestamp(c.clipEnd)}</span></div>
              <div className="flex-1 min-w-0">
                <p className="text-zinc-800 dark:text-zinc-200 font-medium">{c.title}</p>
                {c.takeaways.length > 0 && <p className="mt-1 text-sm text-zinc-500">{c.takeaways.join(" · ")}</p>}
              </div>
              <button
                title="生成分享海报"
                onClick={(e) => { e.stopPropagation(); setPoster({ text: c.takeaways.length > 0 ? c.takeaways[0] : c.title, time: c.clipStart, label: c.title }); }}
                className="shrink-0 self-start opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-zinc-400 hover:text-amber-500"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-5 h-5"><path d="M4 12v8a2 2 0 002 2h12a2 2 0 002-2v-8" /><polyline points="16 6 12 2 8 6" /><line x1="12" y1="2" x2="12" y2="15" /></svg>
              </button>
            </div>
          ))}
        </>
      )}
      <PosterDialog episode={episode} data={poster} onClose={() => setPoster(null)} />
    </div>
  );
}

function QATab({ episode }: { episode: Episode }) {
  if (episode.qas.length === 0) return <EmptyState text="No Q&A available" />;
  return (
    <div className="space-y-4">
      {episode.qas.map((qa, i) => (
        <div key={i} className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="p-4 bg-blue-50 dark:bg-blue-950/30 border-b border-zinc-200 dark:border-zinc-800">
            <div className="flex items-start gap-2"><span className="shrink-0 w-6 h-6 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold">Q</span><div><p className="font-medium text-zinc-900 dark:text-zinc-100">{qa.question}</p>{qa.questionSpeaker && <span className="text-xs text-zinc-400 mt-1">— {qa.questionSpeaker}</span>}</div></div>
          </div>
          <div className="p-4">
            <div className="flex items-start gap-2"><span className="shrink-0 w-6 h-6 rounded-full bg-green-600 text-white flex items-center justify-center text-xs font-bold">A</span><div><p className="text-zinc-700 dark:text-zinc-300 leading-relaxed">{qa.answer}</p>{qa.answerSpeaker && <span className="text-xs text-zinc-400 mt-1">— {qa.answerSpeaker}</span>}</div></div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// AI Chat
// ---------------------------------------------------------------------------

function ChatTab({
  episodeId,
  episode,
  seekTo,
  pendingAnchor,
  onPendingAnchorConsumed,
}: {
  episodeId: string;
  episode: Episode;
  seekTo?: (t: number) => void;
  /** When set: immediately create an anchored session, select it, prefill input. */
  pendingAnchor?: { anchor: ChatAnchor; prefill?: string } | null;
  onPendingAnchorConsumed?: () => void;
}) {
  // null = the legacy default conversation for this episode
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [defaultStats, setDefaultStats] = useState<{ messageCount: number; lastMessage: string | null }>({ messageCount: 0, lastMessage: null });
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const chatEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadSessions = useCallback(async () => {
    try {
      const d = await listChatSessions(episodeId);
      setSessions(d.sessions || []);
      setDefaultStats(d.default || { messageCount: 0, lastMessage: null });
    } catch { /* sidebar is best-effort */ }
  }, [episodeId]);

  const loadMessages = useCallback(async (sessionId: string | null) => {
    setLoadingHistory(true);
    try {
      if (sessionId === null) {
        const d = await listChatMessages(episodeId);
        setMessages(d.messages || []);
      } else {
        const d = await listSessionMessages(sessionId);
        setMessages(d.messages || []);
      }
    } catch {
      setMessages([]);
    } finally {
      setLoadingHistory(false);
    }
  }, [episodeId]);

  useEffect(() => {
    loadSessions();
    loadMessages(activeSessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodeId]);

  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  // Anchored session creation from chapter cards / text selections.
  useEffect(() => {
    if (!pendingAnchor) return;
    let cancelled = false;
    (async () => {
      try {
        const s = await createChatSession(episodeId, { anchor: pendingAnchor.anchor });
        if (cancelled) return;
        await loadSessions();
        setActiveSessionId(s.id);
        await loadMessages(s.id);
        if (pendingAnchor.prefill) setInput(pendingAnchor.prefill);
        setTimeout(() => inputRef.current?.focus(), 50);
      } catch { /* leave the user on the current session */ }
      onPendingAnchorConsumed?.();
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAnchor]);

  const handleNewSession = async () => {
    try {
      const s = await createChatSession(episodeId);
      await loadSessions();
      setActiveSessionId(s.id);
      setMessages([]);
      setLoadingHistory(false);
      inputRef.current?.focus();
    } catch { /* ignore */ }
  };

  const handleSelectSession = (sessionId: string | null) => {
    if (sending) return;
    setActiveSessionId(sessionId);
    loadMessages(sessionId);
  };

  const handleRename = async (sessionId: string) => {
    const title = renameValue.trim();
    if (!title) { setRenamingId(null); return; }
    setRenamingId(null);
    setSessions((p) => p.map((s) => (s.id === sessionId ? { ...s, title } : s)));
    try {
      await renameChatSession(sessionId, title);
    } catch {
      loadSessions();
    }
  };

  const handleDelete = async (sessionId: string) => {
    if (!window.confirm("删除这个对话？其消息将一并删除（不影响其他对话）。")) return;
    try {
      await deleteChatSession(sessionId);
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        loadMessages(null);
      }
      loadSessions();
    } catch { /* ignore */ }
  };

  const handleSend = async () => {
    const text = input.trim(); if (!text || sending) return;
    const userMsg: ChatMsg = { id: `temp-${Date.now()}`, episodeId, role: "user", content: text, createdAt: new Date().toISOString() };
    setMessages((p) => [...p, userMsg]); setInput(""); setSending(true);
    try {
      const res = activeSessionId === null
        ? await sendChatMessage(episodeId, text)
        : await sendSessionMessage(activeSessionId, text);
      setMessages((p) => { const u = p.filter((m) => m.id !== userMsg.id); return [...u, res.userMessage, res.assistantMessage]; });
      loadSessions(); // refresh titles/counts (auto-title may have fired)
    } catch (e: any) {
      setMessages((p) => [...p, { id: `err-${Date.now()}`, episodeId, role: "assistant", content: `Error: ${e.message}`, createdAt: new Date().toISOString() }]);
    } finally { setSending(false); }
  };

  const suggestions = [`What is the main argument in "${episode.source.title}"?`, "Summarize the key points in 3 bullets", "What are the controversial claims made?", "What questions remain unanswered?"];

  const anchorBadge = (s: ChatSession) => {
    if (!s.anchor) return null;
    const label = s.anchor.type === "chapter" ? `📖 第 ${(s.anchor.chapterIndex ?? 0) + 1} 章`
      : s.anchor.type === "quote" ? "✂️ 划词"
      : s.anchor.type === "article" ? "📄 长文" : null;
    return label ? <span className="ml-1 text-[10px] text-blue-500 dark:text-blue-400">{label}</span> : null;
  };

  const markdownComponents = useMemo(
    () => buildMarkdownComponents(seekTo, Boolean(seekTo)),
    [seekTo]
  );

  return (
    <div className="flex flex-col h-[640px]">
      <div className="flex items-center justify-between px-3 py-1.5 mb-2 rounded-lg bg-zinc-100 dark:bg-zinc-800/60 text-xs text-zinc-500">
        <span>💬 AI 深度追问（可开多个对话，也可从章节/划词发起）</span>
        <span>🔒 个人独立对话历史（仅你可见）</span>
      </div>
      <div className="flex flex-1 gap-3 min-h-0">
        {/* Session sidebar */}
        <div className="w-52 shrink-0 flex flex-col border border-zinc-200 dark:border-zinc-800 rounded-xl bg-white dark:bg-zinc-900 overflow-hidden">
          <button
            onClick={handleNewSession}
            className="m-2 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
          >
            ＋ 新对话
          </button>
          <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1">
            <button
              onClick={() => handleSelectSession(null)}
              className={`w-full text-left px-2.5 py-2 rounded-lg text-xs transition-colors ${activeSessionId === null ? "bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300" : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}
              title="本节目的初始对话"
            >
              <span className="font-medium">💬 默认对话</span>
              {defaultStats.messageCount > 0 && (
                <span className="ml-1 text-[10px] text-zinc-400">{defaultStats.messageCount}</span>
              )}
              {defaultStats.lastMessage && (
                <p className="mt-0.5 line-clamp-1 text-[10px] text-zinc-400">{defaultStats.lastMessage}</p>
              )}
            </button>
            {sessions.map((s) => (
              <div
                key={s.id}
                className={`group rounded-lg transition-colors ${activeSessionId === s.id ? "bg-blue-50 dark:bg-blue-950/50" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}
              >
                {renamingId === s.id ? (
                  <input
                    autoFocus
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={() => handleRename(s.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRename(s.id);
                      if (e.key === "Escape") setRenamingId(null);
                    }}
                    className="w-full px-2.5 py-2 text-xs bg-white dark:bg-zinc-900 border border-blue-400 rounded-lg outline-none text-zinc-900 dark:text-zinc-100"
                  />
                ) : (
                  <button
                    onClick={() => handleSelectSession(s.id)}
                    onDoubleClick={() => { setRenamingId(s.id); setRenameValue(s.title); }}
                    className={`w-full text-left px-2.5 py-2 text-xs ${activeSessionId === s.id ? "text-blue-700 dark:text-blue-300" : "text-zinc-600 dark:text-zinc-400"}`}
                    title="单击切换，双击重命名"
                  >
                    <span className="font-medium line-clamp-1">{s.title}</span>{anchorBadge(s)}
                    {s.lastMessage && <p className="mt-0.5 line-clamp-1 text-[10px] text-zinc-400">{s.lastMessage}</p>}
                  </button>
                )}
                <div className="hidden group-hover:flex items-center gap-1 px-2 pb-1.5">
                  <button
                    onClick={() => { setRenamingId(s.id); setRenameValue(s.title); }}
                    className="text-[10px] text-zinc-400 hover:text-blue-500"
                  >
                    重命名
                  </button>
                  <span className="text-[10px] text-zinc-300 dark:text-zinc-600">·</span>
                  <button
                    onClick={() => handleDelete(s.id)}
                    className="text-[10px] text-zinc-400 hover:text-red-500"
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Message stream */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 overflow-y-auto space-y-3 mb-4">
            {loadingHistory ? <div className="text-center py-8 text-zinc-400">Loading chat history...</div> : messages.length === 0 ? (
              <div className="space-y-4">
                <div className="text-center py-8"><p className="text-zinc-400 mb-4">Ask AI about this episode</p></div>
                <div className="grid gap-2 sm:grid-cols-2">{suggestions.map((q, i) => <button key={i} onClick={() => setInput(q)} className="text-left p-3 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 hover:border-blue-400 dark:hover:border-blue-600 text-zinc-600 dark:text-zinc-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors">{q}</button>)}</div>
              </div>
            ) : messages.map((msg) => (
              <div key={msg.id} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[85%] px-4 py-3 rounded-2xl text-sm ${msg.role === "user" ? "bg-blue-600 text-white rounded-br-md whitespace-pre-wrap" : "bg-white dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700 rounded-bl-md"}`}>
                  {msg.role === "assistant" ? (
                    <div className="prose prose-sm dark:prose-invert max-w-none prose-p:my-1 prose-li:my-0.5 prose-headings:mt-3 prose-headings:mb-1">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm, remarkMath]}
                        rehypePlugins={[rehypeKatex]}
                        components={markdownComponents}
                      >
                        {normalizeMathDelimiters(msg.content)}
                      </ReactMarkdown>
                    </div>
                  ) : msg.content}
                </div>
              </div>
            ))}
            {sending && <div className="flex justify-start"><div className="px-4 py-3 rounded-2xl rounded-bl-md bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"><div className="flex gap-1"><span className="w-2 h-2 rounded-full bg-zinc-400 animate-bounce" /><span className="w-2 h-2 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "150ms" }} /><span className="w-2 h-2 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "300ms" }} /></div></div></div>}
            <div ref={chatEndRef} />
          </div>
          <div className="flex gap-2">
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && handleSend()}
              placeholder={activeSessionId === null ? "Ask about this episode..." : "在这个对话中继续提问..."}
              disabled={sending}
              className="flex-1 px-4 py-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 text-sm focus:ring-2 focus:ring-blue-500 outline-none disabled:opacity-50 placeholder:text-zinc-400"
            />
            <button onClick={handleSend} disabled={!input.trim() || sending} className="px-4 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-zinc-300 dark:disabled:bg-zinc-700 text-white text-sm font-medium transition-colors">Send</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return <div className="text-center py-16 text-zinc-400"><p>{text}</p></div>;
}

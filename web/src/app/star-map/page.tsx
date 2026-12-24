"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { listEpisodes, formatDuration, getGoogleLoginUrl } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Episode } from "@/lib/types";
import { STAR_THEMES, UNCLASSIFIED_THEME, EPISODE_THEMES, type StarTheme } from "./themes";

// Fixed cluster centers in a 1000x640 viewBox, hand-placed so the two
// heaviest clusters (ai, meaning) get the middle of the sky.
const CLUSTER_CENTERS: Record<string, { x: number; y: number }> = {
  ai: { x: 290, y: 320 },
  meaning: { x: 720, y: 300 },
  software: { x: 160, y: 125 },
  science: { x: 490, y: 105 },
  writing: { x: 855, y: 115 },
  society: { x: 530, y: 525 },
  startup: { x: 145, y: 535 },
  unclassified: { x: 885, y: 540 },
};

const VIEW_W = 1000;
const VIEW_H = 640;
const GOLDEN_ANGLE = 2.399963229728653;

// Deterministic 0..1 hash so star placement is stable across renders.
function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

interface Star {
  episode: Episode;
  theme: StarTheme;
  x: number;
  y: number;
  r: number;
}

interface Cluster {
  theme: StarTheme;
  stars: Star[];
  hours: number;
  cx: number;
  cy: number;
}

function buildClusters(episodes: Episode[]): Cluster[] {
  const byTheme = new Map<string, Episode[]>();
  for (const ep of episodes) {
    const key = EPISODE_THEMES[ep.id] ?? UNCLASSIFIED_THEME.key;
    const list = byTheme.get(key) ?? [];
    list.push(ep);
    byTheme.set(key, list);
  }

  const themes = [...STAR_THEMES, UNCLASSIFIED_THEME].filter((t) =>
    byTheme.has(t.key),
  );

  return themes.map((theme) => {
    const eps = [...(byTheme.get(theme.key) ?? [])].sort(
      (a, b) => (b.source.duration || 0) - (a.source.duration || 0),
    );
    const center = CLUSTER_CENTERS[theme.key] ?? { x: VIEW_W / 2, y: VIEW_H / 2 };
    const clusterR = 30 + 15 * Math.sqrt(eps.length);
    const stars = eps.map((episode, i) => {
      const dist = clusterR * Math.sqrt((i + 0.5) / eps.length);
      const angle = i * GOLDEN_ANGLE + hash01(episode.id) * 0.6;
      const duration = episode.source.duration || 0;
      return {
        episode,
        theme,
        x: center.x + dist * Math.cos(angle),
        y: center.y + dist * Math.sin(angle) * 0.82,
        r: Math.min(13, 2.6 + 9 * Math.sqrt(duration / 14400)),
      };
    });
    return {
      theme,
      stars,
      hours: eps.reduce((sum, e) => sum + (e.source.duration || 0), 0) / 3600,
      cx: center.x,
      cy: center.y,
    };
  });
}

// Faint background stars, deterministic so they don't twinkle on re-render.
const BG_STARS = Array.from({ length: 160 }, (_, i) => ({
  x: hash01(`bg-x-${i}`) * VIEW_W,
  y: hash01(`bg-y-${i}`) * VIEW_H,
  r: 0.5 + hash01(`bg-r-${i}`) * 1.1,
  o: 0.15 + hash01(`bg-o-${i}`) * 0.45,
}));

export default function StarMapPage() {
  const { user, loading: authLoading } = useAuth();
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hovered, setHovered] = useState<Star | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const all: Episode[] = [];
        let offset = 0;
        for (;;) {
          const data = await listEpisodes(100, offset);
          all.push(...data.episodes);
          offset += data.episodes.length;
          if (data.episodes.length === 0 || offset >= data.total) break;
        }
        if (!cancelled) {
          setEpisodes(all);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Failed to load episodes");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authLoading, user]);

  const clusters = useMemo(() => buildClusters(episodes), [episodes]);
  const totalHours = useMemo(
    () => episodes.reduce((sum, e) => sum + (e.source.duration || 0), 0) / 3600,
    [episodes],
  );

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <header className="border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3">
            <span className="text-2xl">🎙️</span>
            <span className="text-xl font-bold text-zinc-900 dark:text-zinc-100">
              Lumen Pod
            </span>
            <span className="text-sm text-zinc-400">库星图</span>
          </Link>
          <div className="flex items-center gap-3">
            <Link
              href="/star-map"
              className="px-3 py-1.5 text-sm rounded-lg bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 transition-colors"
            >
              ✨ 库星图
            </Link>
            <Link
              href="/search"
              className="px-3 py-1.5 text-sm rounded-lg bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 transition-colors"
            >
              🔍 Search
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-8">
        {loading && (
          <div className="text-center py-20 text-zinc-400">Loading...</div>
        )}
        {error && (
          <div className="text-center py-20 text-red-500">Error: {error}</div>
        )}
        {!loading && !error && !user && (
          <div className="text-center py-20">
            <p className="text-4xl mb-4">✨</p>
            <p className="text-zinc-400 text-lg">Sign in to see your library star map.</p>
            <a
              href={getGoogleLoginUrl()}
              className="inline-block mt-4 px-4 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
            >
              Sign in
            </a>
          </div>
        )}
        {!loading && !error && user && episodes.length === 0 && (
          <div className="text-center py-20">
            <p className="text-4xl mb-4">✨</p>
            <p className="text-zinc-400 text-lg">No episodes yet</p>
          </div>
        )}

        {!loading && !error && episodes.length > 0 && (
          <>
            <div className="flex items-baseline gap-3 mb-4">
              <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                库星图
              </h1>
              <span className="text-sm text-zinc-500 dark:text-zinc-400">
                {episodes.length} episodes · {totalHours.toFixed(1)} 小时 · 星的大小按时长，点击打开
              </span>
            </div>

            <div className="relative rounded-2xl overflow-hidden border border-zinc-800 bg-zinc-950 shadow-sm">
              <svg
                viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
                className="block w-full h-auto"
                role="img"
                aria-label="Lumen Pod 库星图"
                onMouseLeave={() => setHovered(null)}
              >
                {BG_STARS.map((s, i) => (
                  <circle key={i} cx={s.x} cy={s.y} r={s.r} fill="#e4e4e7" opacity={s.o} />
                ))}
                {clusters.map((cluster) => (
                  <g key={cluster.theme.key}>
                    <text
                      x={cluster.cx}
                      y={cluster.cy - (34 + 15 * Math.sqrt(cluster.stars.length))}
                      textAnchor="middle"
                      fill={cluster.theme.color}
                      fontSize="15"
                      fontWeight="600"
                      opacity="0.9"
                    >
                      {cluster.theme.name}
                    </text>
                    {cluster.stars.map((star) => (
                      <a
                        key={star.episode.id}
                        href={`/episodes/${star.episode.id}`}
                        onMouseEnter={() => setHovered(star)}
                        onFocus={() => setHovered(star)}
                        aria-label={star.episode.source.title}
                      >
                        <circle
                          cx={star.x}
                          cy={star.y}
                          r={star.r + 5}
                          fill={star.theme.color}
                          opacity={hovered?.episode.id === star.episode.id ? 0.35 : 0.12}
                        />
                        <circle
                          cx={star.x}
                          cy={star.y}
                          r={star.r}
                          fill={star.theme.color}
                          opacity={hovered && hovered.episode.id !== star.episode.id ? 0.45 : 0.95}
                          stroke={hovered?.episode.id === star.episode.id ? "#fff" : "none"}
                          strokeWidth="1.5"
                          className="transition-opacity"
                        />
                      </a>
                    ))}
                  </g>
                ))}
              </svg>

              {hovered && (
                <div
                  className="pointer-events-none absolute z-10 max-w-xs rounded-xl border border-zinc-700 bg-zinc-900/95 px-3.5 py-2.5 shadow-xl"
                  style={{
                    left: `${Math.min(88, Math.max(2, (hovered.x / VIEW_W) * 100))}%`,
                    top: `${Math.min(82, Math.max(2, (hovered.y / VIEW_H) * 100))}%`,
                    transform: "translate(-50%, -130%)",
                  }}
                >
                  <p className="text-sm font-medium leading-snug text-zinc-100">
                    {hovered.episode.source.title}
                  </p>
                  <p className="mt-1 text-xs text-zinc-400">
                    {hovered.episode.source.author && <>{hovered.episode.source.author} · </>}
                    {formatDuration(hovered.episode.source.duration || 0)} · {hovered.theme.name}
                  </p>
                </div>
              )}
            </div>

            <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
              {clusters.map((cluster) => (
                <div
                  key={cluster.theme.key}
                  className="flex items-center gap-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3.5 py-2.5"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: cluster.theme.color }}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {cluster.theme.name}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      {cluster.stars.length} 条 · {cluster.hours.toFixed(1)} 小时
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

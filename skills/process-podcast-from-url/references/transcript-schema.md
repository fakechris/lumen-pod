# Transcript & Episode schema for lumen-pod

This is the exact JSON shape lumen-pod's `Store::insert_episode` accepts. All field names are **camelCase**. Optional fields can be omitted (they get a sensible default). Top-level `id` is auto-generated if you pass an empty string.

Source of truth: `crates/lumen-pod-core/src/episode.rs` and `crates/lumen-pod-mcp/src/lib.rs::tools()`.

## Top-level Episode

```json
{
  "id": "",
  "source": { ... },
  "altSources": [ ... ],
  "embedPreference": "twitter" | null,
  "processing": { ... },
  "summary": { ... } | null,
  "chapters": [ ... ],
  "mindmap": { ... } | null,
  "transcript": { ... } | null,
  "keywords": [ ... ],
  "highlights": [ ... ],
  "qas": [ ... ],
  "clips": [],
  "article": { ... } | null,
  "shownotes": "..." | null,
  "isRead": false,
  "tags": ["auto-processed"],
  "collectionId": null,
  "ownerId": null,
  "visibility": "public",
  "createdAt": "2026-10-18T11:00:00Z",
  "updatedAt": "2026-10-18T11:00:00Z"
}
```

The host fills `createdAt` / `updatedAt` on insert — pass them or omit. Same for `ownerId` (only the API-token viewer sets it to `null`; OAuth viewers get their user id).

## `source` (required)

```json
{
  "url": "https://...",
  "platform": "youtube | bilibili | xiaoyuzhou | twitter | apple | spotify | other",
  "title": "...",
  "author": "...",
  "publishedAt": "2024-01-01T00:00:00Z" | null,
  "thumbnailUrl": "https://..." | null,
  "duration": 3600.0,
  "feedUrl": null,
  "description": "..." | null,
  "podcastName": "..." | null,
  "episodeCoverUrl": "..." | null,
  "language": "en | zh | ja | ..." | null,
  "audioPath": null
}
```

`audioPath` is filled by the server after `pod_upload_audio_guide` runs (it becomes `"/audio/<episode_id>.mp3"`).

## `altSources` / `embedPreference` (optional — multi-source episodes)

同一内容在两个平台都有时（如 X 视频 + YouTube twin），episode 可以登记多个来源：

- **主 `source`**：元数据展示来源 + 去重键。选元数据更全的一方（通常 YouTube：正式标题、完整简介、原生章节、字幕快车道），`source.url` 用该平台 URL。
- **`altSources[]`**：其余来源的登记表，每项至少 `url` + `platform`，其余为该平台副本的元数据快照：

```json
{
  "url": "https://x.com/user/status/1234",
  "platform": "twitter",
  "title": "推文标题（可省）",
  "author": "handle（可省）",
  "publishedAt": "2026-11-07T00:00:00Z" | null,
  "thumbnailUrl": null,
  "duration": 2654.5,
  "description": "推文正文（可省）"
}
```

- **`embedPreference`**：指定优先渲染哪个平台的嵌入（如 `"twitter"`）。省略时前端按内置顺序 `twitter > youtube > bilibili` 选——同为 X + YouTube 时 X 视频嵌入优先。

注意：
- `altSources` 的 URL 也参与查重——任一平台的 URL 再次提交 `pod_exists` / `submit-url` 都会命中现有 episode。
- 转写、章节、音频只有一条时间轴（对齐主 `source` 的时长）。两平台时长差 <1% 可忽略。
- 更新已发布 episode 的来源时，`source` 和 `altSources` 都是**整体替换**（同 `pod_update` 的语义）：改主来源时把原主来源挪进 `altSources`，服务端会同步刷新去重键 `source_url` 列。

## `processing` (required)

```json
{
  "status": "pending | processing | done | error",
  "asrEngine": "youtube-subs | sensevoice-small | volcengine-doubao-v2 | ...",
  "llmModel": "claude-4-opus | MiniMax-M3.1-Flash-Preview | ...",
  "processedAt": "2024-01-01T00:00:00Z" | null,
  "agentId": "<your agent id>",
  "error": null
}
```

`status` defaults to `"pending"` if you set nothing; the Web UI will treat a `"pending"` episode as in-flight. Set `"done"` on successful publish, `"error"` on failure (with a message in `error`).

## `summary` (optional but recommended)

```json
{
  "oneLiner": "One sentence thesis of the episode.",
  "abstract": "200-500 word overview in the user's preferred language.",
  "keyTakeaways": ["Take 1", "Take 2", "Take 3"],
  "thinkingQuestions": ["What if...?", "How might...?"],
  "glossary": [
    {"term": "Cognitive Load", "definition": "Total mental effort in working memory."}
  ]
}
```

`abstract` and `oneLiner` are required if you set the field. `thinkingQuestions` and `glossary` default to `[]`.

## `chapters` (optional)

```json
[
  {
    "title": "Introduction",
    "startTime": 0.0,
    "endTime": 120.0,
    "summary": "The host introduces today's topic...",
    "hasAds": false,
    "deepRead": null
  }
]
```

`deepRead` is filled lazily by `POST /api/episodes/<id>/chapters/<idx>/deep-read` — you do not need to write it during `pod_publish`.

## `transcript` (optional but recommended)

The shape is intentionally compatible with **lumen-cut**'s `Doc` (so you can pipe lumen-cut's ASR output directly). If your ASR produces something else, convert it to this shape.

```json
{
  "paragraphs": [
    {
      "id": 1,
      "speaker": "Lex Fridman",
      "sentences": [
        {
          "id": "s1",
          "text": "Welcome to the show.",
          "words": [
            {"id": "w0", "text": "Welcome", "start": 0.0, "end": 0.5}
          ]
        }
      ]
    }
  ],
  "translations": {
    "zh": {
      "s1": {"text": "欢迎收听本期节目。"}
    }
  }
}
```

- `paragraphs[].id` is `u32`. Sequential is fine.
- `paragraphs[].speaker` is `Option<String>`. Use the real name once you have mapped it (see `speaker-mapping.md`); before that, keep whatever the ASR gave you.
- `paragraphs[].sentences[].id` is a `String` (not a number). Use `"s1"`, `"s2"`, ... or any unique string. Other fields (e.g. `highlights[].cueId`, translations) reference these ids.
- `paragraphs[].sentences[].words[].start` / `end` are **seconds** (float, not MM:SS).
- `translations` is a 2-level `BTreeMap` keyed by language code → **sentence id** → translation text (`{"zh": {"s1": {"text": "…"}}}`). Non-Chinese sources generate `zh` by default — the full batching/salvage/alignment pipeline lives in `references/translation.md`. The key set must align 1:1 with every sentence id or the translation is not written at all (never publish a half translation).

## YouTube auto-generated subs (`json3`)

`yt-dlp --write-auto-subs --sub-format "json3/vtt/srt"` stores YouTube's ASR captions as `<ID>.<lang>.json3`. Shape, abridged:

```json
{"events": [
  {"tStartMs": 13530, "dDurationMs": 3000,
   "segs": [{"utf8": "I'm Peter from"}, {"utf8": "\n"}, {"utf8": "Sweden and today"}, {"utf8": "\n"}, {"utf8": "we're going to talk about"}]},
  {"tStartMs": 18660, "dDurationMs": 3270,
   "segs": [{"utf8": "Sweden and today"}, {"utf8": "\n"}, {"utf8": "we're going to talk about"}, {"utf8": "\n"}, {"utf8": "large language models"}]}
]}
```

Auto-captions are **rolling windows**: each event re-displays the last two or three lines, so its text repeats what earlier events already showed and its `dDurationMs` runs into the events that follow. Parse them as follows:

1. **Text — keep only the new line.** An event's newly spoken text is its **last** `segs[]` entry; the entries before it repeat earlier lines and the `"\n"` entries are separators. Drop events that are only `"\n"` and events whose new line repeats the previous event's.
2. **Timing — anchor on the event start only.** Ignore `dDurationMs`. One sentence per new line: `start` = `tStartMs / 1000`; a sentence's `end` is the next sentence's `start`, and the last sentence's `end` is `source.duration`. Two kept lines sharing a start are joined into one sentence (a sentence needs `start < end`).
3. **Words — interpolate evenly** across the sentence span, anchoring the last word at the sentence end.
4. **Trailing events** — drop events that start at or after `source.duration` (auto-captions often run on into the end card or an ad).
5. **Validate** with the G3 word-timestamp check (`references/quality-gates.md`) before anything else reads the transcript.

Because the last sentence's `end` is pinned to `source.duration`, G3's coverage test cannot use `max(sentence.end)` on this path — it would always read 100%. Judge coverage by the **last kept cue's start** instead (deviating more than 10% from `source.duration` → investigate whether the captions were cut short and fall back to the ASR path if they were).

Cutting sentences by event start + duration fails that check on every long video: consecutive windows overlap, so sentence N ends after sentence N+1 has begun and the flattened word times stop being monotonic (2026-11-22: 1,253 and 3,417 violations on two runs; 0 after switching to this method).

Human-timed (manual) subtitles are not rolling: their cues do not repeat and their durations are real, so there one sentence per cue with the cue's own start and end is correct. VTT/SRT written for the same auto-captions carries the same rolling structure — keep each cue's last line and anchor on its start.

## Official transcript formats (`podcast:transcript`)

Podcasting 2.0 feeds advertise official transcripts per `<item>` as `<podcast:transcript url="..." type="..." rel="captions|captions_verified"/>`. Three formats appear in the wild — all convert to the shape above with **one sentence per cue, one Word per cue** (the Word carries the cue's start/end so sentence timing stays exact):

### `text/vtt` (WebVTT)

```
WEBVTT

00:00:04.730 --> 00:00:06.360
Gamut Podcast Network.
```

- Cue line is `HH:MM:SS.mmm --> HH:MM:SS.mmm` (times are absolute; the `MM:SS.mmm` short form also occurs — treat missing hours as 0). Convert to **seconds**.
- Strip `WEBVTT` headers, NOTE blocks, `<v Speaker>` voice tags (capture the name into `paragraphs[].speaker` when present) and inline tags (`<c>`, `<i>`, `&amp;` entities).
- Merge consecutive cues into one sentence while the text clearly continues (cue ends without sentence punctuation and the next cue starts lowercase); keep each cue's own timing on its Word.

### `text/srt` (SubRip)

```
1
00:00:04,730 --> 00:00:06,360
Gamut Podcast Network.
```

Same as VTT except: a numeric index line precedes each cue and the millisecond separator is a **comma**. Drop the index lines; stripping, merging and timing are identical.

### `application/json` (Podcasting 2.0 JSON transcript)

```json
{
  "version": "1.0.0",
  "segments": [
    {"startTime": 4.73, "endTime": 6.36, "body": "Gamut Podcast Network.", "speaker": "Host"}
  ]
}
```

- `segments[].startTime` / `endTime` are already **seconds** (float); `body` is the text, `speaker` is optional.
- No merging needed — segments are usually already sentence-sized.

### Conversion rules (all three formats)

1. Cue → `Sentence { id: "s<N>", text, words: [one Word with the cue's start/end] }`. Do not fabricate per-word timing — one Word per cue is exact and sufficient (the Web UI seeks on sentence-level timestamps).
2. Sentences → paragraphs: break at a pause ≥2s between cues or at a ~30s window; a speaker change also breaks the paragraph.
3. Empty / music-only cues (`♪`, `[Music]`, `(applause)`) are dropped; adjacent duplicate cues (a stuck generator repeating itself) keep only the first.
4. Then run **G3** against `source.duration` as usual (>10% deviation → discard, fall back to the ASR path).

## `keywords` (optional)

```json
[
  {"key": "transformer", "desc": "Neural net architecture behind modern LLMs."},
  {"key": "RLHF", "desc": "Reinforcement learning from human feedback."}
]
```

`desc` is optional.

## `highlights` (optional)

```json
[
  {"time": 342.5, "content": "Key insight: local models will surpass cloud in 2 years.", "cueId": "s42", "note": null}
]
```

- `time` is seconds (float). Web UI turns this into a clickable seek button.
- `cueId` is optional; if you set it, the Web UI scrolls the transcript to that sentence when the highlight is clicked.

## `qas` (optional)

```json
[
  {
    "question": "What is the main argument?",
    "answer": "The speaker argues that...",
    "questionSpeaker": "Lex Fridman",
    "answerSpeaker": "Andrej Karpathy"
  }
]
```

`questionSpeaker` / `answerSpeaker` are optional.

## `clips` (optional, user-generated)

You almost never set this from an automated agent. Leave it `[]`.

## `article` (optional but recommended — YouMind v54 Read-and-Done)

```json
{
  "title": "Compelling, faithful article title",
  "content": "Full markdown article...",
  "format": "markdown | blog | newsletter | xiaohongshu | wechat",
  "lang": "zh | en | ja | ...",
  "focus": "user-supplied angle" | null,
  "generatedAt": "2026-10-18T11:00:00Z"
}
```

`focus` lets the user steer the article to a particular angle. Leave `null` for the default.

## `mindmap` (optional)

```json
{
  "markdown": "# Title\n## Topic 1\n### Sub A\n### Sub B\n## Topic 2\n### Sub C",
  "opml": null
}
```

`opml` is for XMind/MindNode export — leave `null` unless you really need it.

## `tags` (optional)

```json
["auto-processed", "ai", "claude", "..."]
```

`"auto-processed"` is the convention. Add a few topical tags (1-5 max).

## `visibility`

`"public"` (default) or `"private"`. Only set `"private"` when the user asked. Private episodes require `can_publish_private` permission (admins have it by default; OAuth users need to be granted).

## MCP tool: `pod_publish` argument shape

```
Call pod_publish with:
  episode_json: <STRING — the full Episode JSON above, single-quoted or in a heredoc>
```

The tool auto-assigns `id` if you pass `""`, auto-fills `createdAt` / `updatedAt`, and rejects duplicates:

```json
{"status": "duplicate", "url": "..."}
```

If you pass a `LUMEN_POD_API_TOKEN` bearer (or your runtime already has one in the env), the API-token viewer takes ownership automatically.

## MCP tool: `pod_update` argument shape

```
Call pod_update with:
  id: <episode uuid>
  updates_json: <STRING — only the fields you want to change>
```

Both camelCase and snake_case are accepted. Example: setting audio path after upload:

```json
{"source": {"audioPath": "/audio/<episode_id>.mp3", "url": "https://...", "title": "...", "...": "..."}}
```

(yes, you have to re-send the full `source` block — partial nested updates are not supported; `transcript` is replaced the same way)

## REST equivalents for the MCP tools

For runtimes that cannot host the MCP server. Same `Authorization: Bearer $LUMEN_POD_API_TOKEN`; send a browser-like `User-Agent` (curl's default passes — Cloudflare answers `Python-urllib` with 403 / error 1010).

| MCP tool | REST |
|---|---|
| `pod_exists(url, guid?, sha1?)` | `GET /api/episodes/lookup?url=<encoded>&guid=<guid>&sha1=<sha1>` → `200` with the existing episode, `404` when it is new |
| `pod_publish(episode_json)` | `POST /api/episodes` with the Episode JSON → `201 {"id": "…"}`. **No server-side duplicate check** (run Step 0) and a **~2 MB body limit** (run the size check in SKILL.md Step 6) |
| `pod_get(id)` | `GET /api/episodes/<id>` |
| `pod_list` | `GET /api/episodes?limit=100&offset=<n>` — the default limit is 20, the maximum 100 |
| `pod_update(id, updates_json)` | `PATCH /api/episodes/<id>` with the same partial JSON |
| `pod_search(query)` | `GET /api/search?q=<query>&limit=N` |

## REST: raw audio upload

`POST /api/episodes/<id>/audio` — body is the raw audio bytes. Headers:

```
Authorization: Bearer <LUMEN_POD_API_TOKEN>
Content-Type: application/octet-stream
```

Server response:

```json
{"status": "ok", "audioPath": "/audio/<id>.mp3", "format": "mp3", "sizeBytes": 12345678}
```

The server then `PATCH`-es the episode so `source.audioPath = "/audio/<id>.mp3"`. The Web UI swaps the YouTube/Bilibili iframe for a self-hosted `<audio>` tag automatically.

## Other REST endpoints you might need

| Endpoint | Use |
|---|---|
| `GET /api/episodes?limit=N&offset=M` | list episodes (requires Bearer) |
| `GET /api/episodes/<id>` | full episode (Bearer) |
| `PATCH /api/episodes/<id>` | update fields (Bearer, must be owner/admin) |
| `DELETE /api/episodes/<id>` | delete (Bearer, admin) |
| `GET /api/episodes/lookup?url=<url>&guid=<guid>&sha1=<sha1>` | find episode by source URL or content key (Bearer) — see "REST equivalents" above |
| `GET /api/search?q=<query>&limit=N` | full-text search across transcripts (Bearer) |
| `GET /api/me` | current viewer info (Bearer) |
| `POST /api/episodes/<id>/chat` | per-episode AI chat (Bearer) |
| `POST /api/episodes/<id>/article?lang=zh&focus=...` | regenerate article (Bearer) |
| `POST /api/episodes/<id>/chapters/<idx>/deep-read?lang=zh` | regenerate chapter deep-read (Bearer) |
| `POST /api/episodes/<id>/deep-read-all?lang=zh` | batch deep-read all chapters (Bearer) |

All of these require either a valid JWT session cookie or the `LUMEN_POD_API_TOKEN` Bearer. The agent uses the Bearer.

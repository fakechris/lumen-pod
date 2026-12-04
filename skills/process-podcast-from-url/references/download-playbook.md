# Download Playbook — yt-dlp 加固与平台降级链

研究自乔木剪藏（qiaomu-clipper）的下载实现 + lumen-pod 实战经验。目标：在无头环境把一条 URL 可靠地变成音频/视频文件，并明确知道**为什么失败**。

## 1. yt-dlp 加固基线（所有平台通用）

```bash
yt-dlp \
  --ignore-config \          # 用户/系统的 yt-dlp.conf 会有意外行为（乔木特意加的）
  --no-playlist \            # URL 带列表参数时只取单集
  --no-warnings --newline \
  --abort-on-unavailable-fragments \
  --socket-timeout 30 --retries 3 --fragment-retries 3 \
  --match-filter '!is_live & !has_drm' \   # 直播和 DRM 版权视频明确不可下载，快速失败
  --ffmpeg-location "$(command -v ffmpeg)" \
  -f '<格式链>' \
  -o '/tmp/lumen-pod/%(id)s.%(ext)s' \
  -- '<URL>'
```

要点（来自 qiaomu `media_download.py`）：
- **格式链优先 H.264+AAC**，保证任何播放器可放、后续 ffmpeg 抽帧不踩编解码坑：
  `bv*[vcodec^=avc1]+ba[acodec^=mp4a]/bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b`
  （只要音频时用 `ba/b`；合并产物落不了 mp4 时允许 `--merge-output-format mp4/mkv`）
- `--match-filter` 拒直播/DRM：错误信息会含 `does not pass filter`，直接向用户报"直播和受版权保护的视频不能下载"，**不要重试**。
- `ERROR: requested format is not available` → 该视频被平台额外限制（常见于 YouTube），转写/学习不受影响，报告后停止。

## 2. 平台降级链

### B 站（bilibili.com / b23.tv）
yt-dlp 对 B 站经常被 412（风控）。按序尝试：
1. `yt-dlp <加固基线>` 裸试（未登录有时可行，尤其是低清晰度）；
2. 带登录态重试：`--cookies-from-browser safari`（或 chrome/firefox，仅限本机有浏览器时）或 `--cookies /path/to/cookies.txt`（Netscape 格式，可从浏览器插件导出）；
3. `bili audio "<BV>" -o /tmp/lumen-pod/<BV>.wav`（仓库既有工具，自带登录态）；
4. 全部失败：写 `<ID>.error.json`（含每步的 stderr 尾行），停止。不要发布无转写的 episode。

### YouTube
- 匿名优先：YouTube 对登录会话只发需要 token 的 web 播放器，**匿名播放器反而常给直链**（乔木经验）。所以先裸试，遇到 "Sign in to confirm you're not a bot" 再带 cookies 重试。
- 字幕直连：`--write-subs --write-auto-subs --sub-langs "en.*,zh.*,ja.*" --sub-format "json3/vtt/srt" --skip-download` 命中字幕时跳过音频下载与 ASR（最快路径）。
- **JS 运行时**：yt-dlp 2026.11.23 靠 JS 解 YouTube 播放器挑战，默认找 deno（或 `--js-runtimes node`）。没有运行时会退化到精简客户端集，日志出现 `No supported JavaScript runtime` 警告，格式可能缺失。
- **客户端名会过期**：`--extractor-args "youtube:player_client=<name>"` 里的名字若当前版本不支持，yt-dlp 只打一条 `Skipping unsupported client "<name>"` 警告，然后**静默回落默认客户端**（`android_creator` 在 2026.11.23 已不存在）。指定客户端后在日志里确认没有这条警告，否则你以为在测 B，实际跑的还是默认集。
- **流选择与 format 18 定点截断**：默认客户端不给直链时，常只剩 format 18（360p 合流）可下，音频从视频里抽。format 18 会在**同一视频的固定字节数处截断**（Joe Armstrong `lKXe3HUG2l4`：1,081,283 字节；Bret Victor `oUaOucZRlmE`：1,191,049 字节——换客户端、换 IP、换直链、断点续传，每次都断在同一处）。同一字节数复现即为此类截断，重试无意义：`-F` 列格式，改拿**纯音频 itag**（`-f ba` / `140` / `139`；带 `-N` 后缀的是多音轨变体，取原声那条），下完用 `ffprobe` 核对时长（G6）。
- **限速**：bot 校验 → 等 20 秒重试；429 → 冷却 10 分钟。字幕只取需要的语言，并发拉多语言字幕会触发 429。优先 IPv4（`--force-ipv4`），本机到 googlevideo 的 IPv6 明显更慢。

### X / Twitter
yt-dlp 常选中一条 ~28 KB/s 的 HLS 音频流，能爬几个小时。卡住就 `-F` 改拿直链 http mp4 变体（2026-11-08：3h46m 的 X 视频，136 MB 直链约 30 秒下完）。

### 小宇宙 / 播客 RSS
- 页面或 RSS 里的 `mediaUrl`（如 `media.xyzcdn.net/*.m4a`）是直链，直接 `curl -L` 或 yt-dlp 均可，无需登录。
- **先探 `podcast:transcript` 再下载音频**（SKILL.md Step 1a）：feed 里带官方转写标签时整段音频+ASR 都省掉。

#### 播客 feed 发现与抓取要点
| 来源 | feed 怎么找 |
|---|---|
| 已知 feedUrl | `source.feedUrl` 直接用 |
| 小宇宙单集页 | 页面 HTML 引用节目 RSS（多为 `feed.xyzfm.space/<id>`）；或 yt-dlp info JSON 里的 feed 字段 |
| Apple Podcasts | `https://itunes.apple.com/lookup?id=<podcastId>&entity=podcast` → `feedUrl`（无登录、无限流，缓存 24h） |
| 裸 RSS 链接 | 直接当 feed 用 |

抓取约定：
- 统一 `curl -sL -A "Mozilla/5.0 (compatible)"`；feed 可能是 gzip（`--compressed`）；
- 大 feed（几百 item）先落盘再 grep 目标 `<item>`（匹配 `<guid>` 或单集 link），不要管道全量解析；
- 单 feed 一轮抓取内只请求一次，避免限速；`ETag`/`Last-Modified` 可用于幂等重跑；
- transcript 文件（VTT/SRT/JSON）同 UA 直链下载，失败一次即放弃走 ASR 路径，不重试硬啃。

### 抖音 / 视频号 / 小红书 / 小鹅通（仅当有浏览器环境时）
这类平台的 CDN 直链带签名和 Referer 校验，无头环境不要硬啃；有浏览器时可参考乔木的思路——从播放器 DOM 的 `video.currentSrc` 或 Performance Resource Timing 里捞已签名直链，交给 helper 用 `Referer: <页面URL> + 浏览器 UA` 抓取。lumen-pod 的 agent 场景默认不做，遇到就明确报告"该平台需要浏览器环境"。

## 3. 下载后的完整性检查

- 文件非 0 字节；`ffprobe -v error -show_entries format=duration -of csv=p=0 <file>` 输出的时长与 info.json 的 `duration` 偏差 < 5%；
- 音频超过 200MB：先 `ffmpeg -i in -ac 1 -ar 16000 -y out.wav` 降采样再喂 ASR（只影响转写输入，发布上传仍用原质量 mp3）；
- **保留 info.json**——`title/ uploader/ duration/ thumbnail/ chapters[]` 后面所有步骤都要用。

## 4. 错误分诊速查

| 信号 | 含义 | 动作 |
|---|---|---|
| `does not pass filter` | 直播 / DRM | 报告，停止 |
| HTTP 412（B站） | 风控 | 降级链 2→3 |
| `Sign in to confirm` | 需要登录 | 带 cookies 重试一次 |
| `Skipping unsupported client "…"`（yt-dlp） | 客户端名在当前版本已不存在，已静默回落默认客户端 | 改用当前支持的客户端名或 `player_client=all`，按 itag 选流 |
| `No supported JavaScript runtime`（yt-dlp） | 缺 JS 运行时，YouTube 格式可能缺失 | 装 deno 或加 `--js-runtimes node` |
| HTTP 429 | 平台限速 | 冷却 10 分钟；字幕只取需要的语言 |
| 下载在同一字节数处中断 / 时长明显偏短 | YouTube format 18 定点截断 | 不重试，换纯音频 itag |
| HLS 下载极慢（X） | 选到了慢 HLS 流 | `-F` 改拿直链 http mp4 |
| `requested format is not available` | 平台限制该视频 | 报告，停止 |
| `video unavailable` / `private` | 视频不存在或私享 | 报告，停止 |
| 下载文件 0 字节 / duration 缺失 | 下载损坏 | 重试一次，再失败写 error sidecar |

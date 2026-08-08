# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

HeyGen MCP is a Model Context Protocol server wrapping the [HeyGen](https://heygen.com) avatar video
API. It exposes eight tools (`create_video`, `generate_video`, `check_video`, `download_video`,
`list_avatars`, `list_voices`, `list_videos`, `get_quota`) over stdio transport. Same shape as the
sibling `evolink-mcp` and `elevenlabs-mcp` servers: ES modules, no build step, no tests, no linter.

## Commands

```bash
npm start          # Run the MCP server (stdio transport)
node index.js      # Same as above
```

## Architecture

- **index.js** — MCP server. Zod input schemas, one `tool()` registration per tool, handlers
  delegate to `heygen.js`. The local `tool()` helper wraps `server.registerTool` so each block reads
  as `(name, description, schema, handler)`; `server.tool()` has that shape too but is deprecated in
  SDK 1.30+, so don't reintroduce it.
- **heygen.js** — HeyGen API client. Everything that touches the network or builds request bodies.

### Two API versions in one client

HeyGen splits across `https://api.heygen.com/v2` (generate, avatars, voices, quota) and
`.../v1` (`video_status.get`, `video.list`), and the two use different response envelopes: v2 returns
`{error, data}` while v1 returns `{code, message, data}` with `code: 100` meaning success. The single
`request()` helper in `heygen.js` normalizes both — a non-2xx status, a non-null `error`, or a v1
`code` other than 100/0 all raise. Route new endpoints through it rather than calling `fetch` directly.

### Key flow: `create_video`

`resolveScenes()` (flat single-scene args, or the `scenes` array which overrides them) →
`generateVideo()` validates each scene and maps it through `buildVideoInput()` into HeyGen's
`video_inputs` array → returns `video_id` → `pollUntilDone()` polls `checkVideo()` every 5s →
optional `downloadVideo()` writes the mp4 to `output_path`.

`buildVideoInput()` is where HeyGen's union types are encoded: `character` is `avatar` or
`talking_photo`, `voice` is `text` (input_text + voice_id) or `audio` (audio_url), `background` is
`color` (value) or `image`/`video` (url). Scene validation lives in `validateScene()` and runs before
any network call, so bad input never spends credits.

### API constraints worth knowing

- `text` max 1500 chars per scene — longer scripts must be split into scenes.
- Video URLs expire 7 days after generation.
- An account can hold 1000+ avatars and 7000+ talking photos, so `list_avatars` filters and caps by
  default and nudges toward a `search` term; never return the raw catalog.
- Generation spends credits. `get_quota` returns seconds; HeyGen bills 1 credit per 60s.

### Environment

Requires `HEYGEN_API_KEY`. The server exits immediately if it's missing. Supports `.env` via `dotenv`.

## Legacy Python scripts

Predate the MCP server and are not part of it. `heygen_discover.py` dumps the avatar catalog to
`avatars_full.json` (~4 MB, 1264 avatars + 7304 talking photos under `data.avatars` /
`data.talking_photos` — never read it whole, query it) and a Spanish voice shortlist to
`voices_shortlist.json`. `heygen_discover_result.json` is output from an earlier round-1 script not in
this repo. `heygen_generate_test.py` generates one hardcoded portrait video (avatar/voice/script as
module constants) and spends credits; the `create_video` tool does the same flow with parameters.
Prefer the MCP tools over all of these.

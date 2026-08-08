#!/usr/bin/env node

import "dotenv/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  generateVideo,
  checkVideo,
  pollUntilDone,
  downloadVideo,
  listAvatars,
  listVoices,
  listVideos,
  getQuota,
  DIMENSIONS,
} from "./heygen.js";

const server = new McpServer({
  name: "heygen",
  version: "1.0.0",
});

// --- Shared schemas ---

const backgroundSchema = z
  .object({
    type: z
      .enum(["color", "image", "video"])
      .default("color")
      .describe("Background kind. 'color' uses value; 'image'/'video' use url."),
    value: z
      .string()
      .optional()
      .describe("6-digit hex color when type=color, e.g. #f5f5f5"),
    url: z
      .string()
      .optional()
      .describe("Publicly reachable image or video URL when type=image or type=video"),
    play_style: z
      .enum(["fit_to_scene", "freeze", "loop", "once"])
      .optional()
      .describe("How a video background plays. Default: fit_to_scene"),
  })
  .describe("Scene background. Omit to keep the avatar's original background.");

const sceneShape = {
  avatar_id: z
    .string()
    .optional()
    .describe("HeyGen avatar ID. Use list_avatars to find one. Required unless talking_photo_id or scenes is given."),
  talking_photo_id: z
    .string()
    .optional()
    .describe("Talking photo ID, as an alternative to avatar_id. Use list_avatars with include_talking_photos."),
  avatar_style: z
    .enum(["normal", "circle", "closeUp", "voiceOnly"])
    .optional()
    .describe("Framing of the avatar. Default: normal"),
  text: z
    .string()
    .max(1500)
    .optional()
    .describe("Script the avatar speaks. Max 1500 characters per scene — split longer scripts across scenes."),
  voice_id: z
    .string()
    .optional()
    .describe("HeyGen voice ID. Use list_voices to find one. Required when text is used."),
  audio_url: z
    .string()
    .optional()
    .describe("Public URL of a pre-recorded audio file to lip-sync instead of text+voice_id."),
  speed: z
    .number()
    .min(0.5)
    .max(1.5)
    .optional()
    .describe("Speech rate (0.5–1.5). Default: 1.0"),
  emotion: z
    .enum(["Excited", "Friendly", "Serious", "Soothing", "Broadcaster"])
    .optional()
    .describe("Delivery style. Only works on voices with emotion_support: true."),
  locale: z
    .string()
    .optional()
    .describe("Locale for multilingual voices, e.g. 'es-MX'. Only for voices with support_locale: true."),
  background: backgroundSchema.optional(),
};

const sceneSchema = z.object(sceneShape);

const dimensionShape = {
  dimension: z
    .enum(Object.keys(DIMENSIONS))
    .default("720p_landscape")
    .describe(
      "Output size preset: 1080p_landscape (1920x1080), 720p_landscape (1280x720), 1080p_portrait (1080x1920), 720p_portrait (720x1280), square (1080x1080)."
    ),
  title: z.string().optional().describe("Title shown in the HeyGen dashboard."),
  caption: z
    .boolean()
    .default(false)
    .describe("Burn subtitles into the video. Default: false"),
};

// Falls back to the flat single-scene arguments when `scenes` is not provided.
function resolveScenes(args) {
  if (args.scenes?.length) return args.scenes;
  return [
    {
      avatar_id: args.avatar_id,
      talking_photo_id: args.talking_photo_id,
      avatar_style: args.avatar_style,
      text: args.text,
      voice_id: args.voice_id,
      audio_url: args.audio_url,
      speed: args.speed,
      emotion: args.emotion,
      locale: args.locale,
      background: args.background,
    },
  ];
}

// Thin wrapper so each tool below reads as (name, description, schema, handler).
// server.tool() has that shape too but is deprecated in SDK 1.30+.
function tool(name, description, inputSchema, handler) {
  server.registerTool(name, { description, inputSchema }, handler);
}

function ok(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

function fail(err) {
  return { isError: true, content: [{ type: "text", text: err.message }] };
}

// --- Tool: create_video ---
tool(
  "create_video",
  "Primary tool — generates an avatar video with HeyGen and waits until it finishes rendering, returning the final video_url. Needs an avatar_id (list_avatars) and a voice_id (list_voices). Pass scenes for a multi-scene video, or avatar_id/text/voice_id for a single scene. Optionally saves the mp4 locally via output_path. Rendering typically takes 1-3 minutes and consumes account credits — check get_quota first for long scripts.",
  {
    ...sceneShape,
    scenes: z
      .array(sceneSchema)
      .optional()
      .describe("Multi-scene video: one entry per scene, each with its own avatar, text, voice and background. Overrides the flat single-scene arguments."),
    ...dimensionShape,
    output_path: z
      .string()
      .optional()
      .describe("Absolute path to save the finished .mp4 (e.g. /tmp/demo.mp4). Directory is created if needed. HeyGen URLs expire after 7 days, so save anything you want to keep."),
    timeout_seconds: z
      .number()
      .int()
      .min(30)
      .max(1800)
      .default(300)
      .describe("Max seconds to wait for rendering. Default: 300. On timeout the video keeps rendering — use check_video with the returned video_id."),
  },
  async (args) => {
    try {
      const scenes = resolveScenes(args);
      const submission = await generateVideo({
        scenes,
        dimension: DIMENSIONS[args.dimension],
        title: args.title,
        caption: args.caption,
      });

      process.stderr.write(
        `[heygen] Submitted video ${submission.video_id} (${scenes.length} scene(s))\n`
      );

      const result = await pollUntilDone(submission.video_id, args.timeout_seconds);

      const response = {
        video_id: submission.video_id,
        status: result.status,
        video_url: result.video_url,
        thumbnail_url: result.thumbnail_url,
        duration_seconds: result.duration_seconds,
        scenes: scenes.length,
        dimension: submission.dimension,
      };

      if (args.output_path) {
        const saved = await downloadVideo({
          videoUrl: result.video_url,
          outputPath: args.output_path,
        });
        response.saved_to = saved.saved_to;
        response.file_size_mb = saved.file_size_mb;
      } else {
        response.note = "video_url expires after 7 days — pass output_path or call download_video to keep it.";
      }

      return ok(response);
    } catch (err) {
      return fail(err);
    }
  }
);

// --- Tool: generate_video ---
tool(
  "generate_video",
  "Submit a video to HeyGen and return the video_id immediately without waiting for rendering. Use this only when you want to poll yourself with check_video (e.g. very long videos); for most cases use create_video instead. Consumes account credits.",
  {
    ...sceneShape,
    scenes: z
      .array(sceneSchema)
      .optional()
      .describe("Multi-scene video: one entry per scene. Overrides the flat single-scene arguments."),
    ...dimensionShape,
  },
  async (args) => {
    try {
      const result = await generateVideo({
        scenes: resolveScenes(args),
        dimension: DIMENSIONS[args.dimension],
        title: args.title,
        caption: args.caption,
      });
      return ok({
        ...result,
        note: "Rendering started. Poll check_video with this video_id (typically 1-3 minutes).",
      });
    } catch (err) {
      return fail(err);
    }
  }
);

// --- Tool: check_video ---
tool(
  "check_video",
  "Check the rendering status of a HeyGen video by video_id. Status is one of pending, waiting, processing, completed or failed. When completed it returns video_url, thumbnail_url, gif_url, caption_url and duration.",
  {
    video_id: z.string().describe("The video ID returned by create_video or generate_video"),
  },
  async ({ video_id }) => {
    try {
      return ok(await checkVideo(video_id));
    } catch (err) {
      return fail(err);
    }
  }
);

// --- Tool: download_video ---
tool(
  "download_video",
  "Download a finished HeyGen video to a local .mp4 file. Pass video_id (the URL is looked up automatically) or a direct video_url. HeyGen video URLs expire 7 days after generation.",
  {
    video_id: z
      .string()
      .optional()
      .describe("Video ID to download. Its status must be 'completed'."),
    video_url: z
      .string()
      .optional()
      .describe("Direct video URL, used instead of looking it up by video_id."),
    output_path: z
      .string()
      .describe("Absolute path for the .mp4 (e.g. /tmp/demo.mp4). Directory is created if needed."),
  },
  async ({ video_id, video_url, output_path }) => {
    try {
      if (!video_id && !video_url) {
        throw new Error("Pass either video_id or video_url.");
      }
      return ok(await downloadVideo({ videoId: video_id, videoUrl: video_url, outputPath: output_path }));
    } catch (err) {
      return fail(err);
    }
  }
);

// --- Tool: list_avatars ---
tool(
  "list_avatars",
  "List avatars available in your HeyGen account, with their avatar_id and preview video. Accounts hold well over a thousand avatars, so always pass a search term to narrow the results before picking one for create_video.",
  {
    search: z
      .string()
      .optional()
      .describe("Case-insensitive substring matched against avatar name and ID, e.g. 'piper' or 'business'."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .default(30)
      .describe("Max avatars to return. Default: 30"),
    include_talking_photos: z
      .boolean()
      .default(false)
      .describe("Also return talking photos (photo avatars) matching the search. Default: false"),
  },
  async ({ search, limit, include_talking_photos }) => {
    try {
      return ok(await listAvatars({ search, limit, includeTalkingPhotos: include_talking_photos }));
    } catch (err) {
      return fail(err);
    }
  }
);

// --- Tool: list_voices ---
tool(
  "list_voices",
  "List HeyGen voices with their voice_id, language, gender and preview_audio URL. Filter by language and gender to find a voice for create_video — emotion_support and support_locale tell you whether the emotion and locale parameters will work with that voice.",
  {
    search: z.string().optional().describe("Case-insensitive substring matched against the voice name."),
    language: z
      .string()
      .optional()
      .describe("Language filter, matched as a substring, e.g. 'Spanish' or 'English'."),
    gender: z.enum(["male", "female"]).optional().describe("Filter by voice gender."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .default(30)
      .describe("Max voices to return. Default: 30"),
  },
  async ({ search, language, gender, limit }) => {
    try {
      return ok(await listVoices({ search, language, gender, limit }));
    } catch (err) {
      return fail(err);
    }
  }
);

// --- Tool: list_videos ---
tool(
  "list_videos",
  "List recent videos in your HeyGen account with their video_id, title, status and creation date. Useful to recover the video_id of something generated earlier — pass that ID to check_video to get its URL and duration.",
  {
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(20)
      .describe("Max videos to return, newest first. Default: 20"),
  },
  async ({ limit }) => {
    try {
      return ok(await listVideos({ limit }));
    } catch (err) {
      return fail(err);
    }
  }
);

// --- Tool: get_quota ---
tool(
  "get_quota",
  "Check remaining HeyGen API credits before generating video. Returns remaining quota in seconds and in credits (HeyGen bills 1 credit per 60 seconds of rendered video).",
  {},
  async () => {
    try {
      return ok(await getQuota());
    } catch (err) {
      return fail(err);
    }
  }
);

// --- Start server ---
async function main() {
  if (!process.env.HEYGEN_API_KEY) {
    process.stderr.write(
      "[heygen] ERROR: HEYGEN_API_KEY environment variable is not set.\n" +
        "Get your API key at https://app.heygen.com/settings?nav=API and set it as HEYGEN_API_KEY.\n"
    );
    process.exit(1);
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("[heygen] HeyGen MCP server running\n");
}

main().catch((err) => {
  process.stderr.write(`[heygen] Fatal error: ${err.message}\n`);
  process.exit(1);
});

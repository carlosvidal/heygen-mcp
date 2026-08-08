import fs from "node:fs";
import path from "node:path";

const V1 = "https://api.heygen.com/v1";
const V2 = "https://api.heygen.com/v2";

function getApiKey() {
  const key = process.env.HEYGEN_API_KEY;
  if (!key) {
    throw new Error(
      "HEYGEN_API_KEY environment variable is not set. " +
        "Get your API key at https://app.heygen.com/settings?nav=API and set it as HEYGEN_API_KEY."
    );
  }
  return key;
}

function headers(json = true) {
  const h = { "X-Api-Key": getApiKey(), Accept: "application/json" };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

function errorMessage(err) {
  if (!err) return null;
  if (typeof err === "string") return err;
  return err.message || err.detail || err.msg || JSON.stringify(err);
}

// HeyGen mixes response shapes: v2 uses {error, data}, v1 uses {code, message, data}.
// A non-2xx status, a non-null `error`, or a v1 `code` other than 100 all mean failure.
async function request(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error("Invalid or unauthorized API key — check HEYGEN_API_KEY.");
  }
  if (res.status === 429) {
    throw new Error("HeyGen rate limit exceeded — wait a few seconds and retry.");
  }

  const msg = errorMessage(body?.error) || body?.message || text.slice(0, 500);

  if (!res.ok) {
    throw new Error(`HeyGen API error ${res.status}: ${msg}${quotaHint(msg)}`);
  }
  if (body?.error) {
    throw new Error(`HeyGen API error: ${msg}${quotaHint(msg)}`);
  }
  if (typeof body?.code === "number" && body.code !== 100 && body.code !== 0) {
    throw new Error(`HeyGen API error ${body.code}: ${msg}${quotaHint(msg)}`);
  }

  return body?.data ?? body;
}

function quotaHint(msg) {
  return /quota|credit|insufficient/i.test(msg || "")
    ? " — run get_quota to check your remaining credits."
    : "";
}

// --- Video inputs ---

// One scene → one entry in the `video_inputs` array of POST /v2/video/generate.
export function buildVideoInput(scene) {
  const character = scene.talking_photo_id
    ? {
        type: "talking_photo",
        talking_photo_id: scene.talking_photo_id,
        ...(scene.talking_photo_style
          ? { talking_photo_style: scene.talking_photo_style }
          : {}),
      }
    : {
        type: "avatar",
        avatar_id: scene.avatar_id,
        avatar_style: scene.avatar_style || "normal",
      };

  const voice = scene.audio_url
    ? { type: "audio", audio_url: scene.audio_url }
    : {
        type: "text",
        input_text: scene.text,
        voice_id: scene.voice_id,
        speed: scene.speed ?? 1.0,
        ...(scene.emotion ? { emotion: scene.emotion } : {}),
        ...(scene.locale ? { locale: scene.locale } : {}),
      };

  const input = { character, voice };

  if (scene.background) {
    const bg = scene.background;
    if (bg.type === "color") {
      input.background = { type: "color", value: bg.value || "#ffffff" };
    } else {
      input.background = {
        type: bg.type,
        url: bg.url,
        ...(bg.type === "video"
          ? { play_style: bg.play_style || "fit_to_scene" }
          : {}),
      };
    }
  }

  return input;
}

export function validateScene(scene, index) {
  const where = `scene ${index + 1}`;
  if (!scene.avatar_id && !scene.talking_photo_id) {
    throw new Error(
      `${where}: needs avatar_id or talking_photo_id — use list_avatars to find one.`
    );
  }
  if (!scene.audio_url) {
    if (!scene.text) {
      throw new Error(`${where}: needs text (or audio_url for pre-recorded audio).`);
    }
    if (!scene.voice_id) {
      throw new Error(`${where}: needs voice_id — use list_voices to find one.`);
    }
    if (scene.text.length > 1500) {
      throw new Error(
        `${where}: text is ${scene.text.length} characters (HeyGen max is 1500 per scene). ` +
          `Split it across multiple scenes.`
      );
    }
  }
  if (scene.background?.type === "color" && scene.background.value &&
      !/^#[0-9a-fA-F]{6}$/.test(scene.background.value)) {
    throw new Error(`${where}: background color must be a 6-digit hex like #f5f5f5.`);
  }
  if (scene.background && scene.background.type !== "color" && !scene.background.url) {
    throw new Error(`${where}: background type '${scene.background.type}' needs a public url.`);
  }
}

// --- Generate ---

export async function generateVideo({ scenes, dimension, title, caption }) {
  scenes.forEach(validateScene);

  const body = {
    video_inputs: scenes.map(buildVideoInput),
    dimension: dimension || { width: 1280, height: 720 },
  };
  if (title) body.title = title;
  if (caption !== undefined) body.caption = caption;

  const data = await request(`${V2}/video/generate`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
  });

  return {
    video_id: data.video_id,
    scenes: scenes.length,
    dimension: body.dimension,
  };
}

// --- Status ---

export async function checkVideo(videoId) {
  const data = await request(
    `${V1}/video_status.get?video_id=${encodeURIComponent(videoId)}`,
    { headers: headers(false) }
  );

  const result = { video_id: videoId, status: data.status };

  if (data.status === "completed") {
    result.video_url = data.video_url || null;
    result.thumbnail_url = data.thumbnail_url || null;
    result.gif_url = data.gif_url || null;
    result.caption_url = data.caption_url || null;
    result.duration_seconds = data.duration ?? null;
    result.note = "video_url expires after 7 days — use download_video to save it locally.";
  }
  if (data.status === "failed") {
    result.error = errorMessage(data.error) || "No details returned by HeyGen.";
  }

  return result;
}

export async function pollUntilDone(videoId, timeoutSeconds = 300) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  const interval = 5000;

  while (Date.now() < deadline) {
    const result = await checkVideo(videoId);

    if (result.status === "completed") return result;
    if (result.status === "failed") {
      throw new Error(`Video ${videoId} failed: ${result.error}`);
    }

    const remaining = Math.round((deadline - Date.now()) / 1000);
    process.stderr.write(
      `[heygen] Video ${videoId}: ${result.status} — ${remaining}s remaining\n`
    );

    await new Promise((r) => setTimeout(r, interval));
  }

  throw new Error(
    `Video ${videoId} timed out after ${timeoutSeconds}s (it is still rendering). ` +
      `Use check_video with this video_id to get the URL later.`
  );
}

// --- Download ---

export async function downloadVideo({ videoId, videoUrl, outputPath }) {
  let url = videoUrl;

  if (!url) {
    const status = await checkVideo(videoId);
    if (status.status !== "completed") {
      throw new Error(
        `Video ${videoId} is '${status.status}', not ready to download.` +
          (status.error ? ` ${status.error}` : "")
      );
    }
    url = status.video_url;
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `Download failed (${res.status}). HeyGen URLs expire after 7 days — regenerate the video if it is older.`
    );
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, buffer);

  const sizeMb = Math.round((buffer.length / 1024 / 1024) * 100) / 100;
  process.stderr.write(`[heygen] Downloaded ${sizeMb} MB → ${outputPath}\n`);

  return { saved_to: outputPath, file_size_mb: sizeMb, source_url: url };
}

// --- Catalog ---

export async function listAvatars({ search, limit = 30, includeTalkingPhotos = false } = {}) {
  const data = await request(`${V2}/avatars`, { headers: headers(false) });
  const term = (search || "").toLowerCase();

  const match = (name, id) =>
    !term ||
    (name || "").toLowerCase().includes(term) ||
    (id || "").toLowerCase().includes(term);

  const avatars = (data.avatars || [])
    .filter((a) => match(a.avatar_name, a.avatar_id))
    .map((a) => ({
      avatar_id: a.avatar_id,
      avatar_name: a.avatar_name,
      gender: a.gender,
      premium: a.premium,
      preview_video_url: a.preview_video_url,
    }));

  const result = {
    total_avatars_in_account: (data.avatars || []).length,
    matched: avatars.length,
    returned: Math.min(avatars.length, limit),
    avatars: avatars.slice(0, limit),
  };

  if (includeTalkingPhotos) {
    const photos = (data.talking_photos || [])
      .filter((p) => match(p.talking_photo_name, p.talking_photo_id))
      .map((p) => ({
        talking_photo_id: p.talking_photo_id,
        talking_photo_name: p.talking_photo_name,
        preview_image_url: p.preview_image_url,
      }));
    result.total_talking_photos = (data.talking_photos || []).length;
    result.talking_photos_matched = photos.length;
    result.talking_photos = photos.slice(0, limit);
  }

  if (!search && result.matched > limit) {
    result.hint = `Showing ${limit} of ${result.matched}. Pass a search term to narrow the list.`;
  }

  return result;
}

export async function listVoices({ search, language, gender, limit = 30 } = {}) {
  const data = await request(`${V2}/voices`, { headers: headers(false) });
  const term = (search || "").toLowerCase();
  const lang = (language || "").toLowerCase();

  const voices = (data.voices || [])
    .filter((v) => !term || (v.name || "").toLowerCase().includes(term))
    .filter((v) => !lang || (v.language || "").toLowerCase().includes(lang))
    .filter((v) => !gender || (v.gender || "").toLowerCase() === gender.toLowerCase())
    .map((v) => ({
      voice_id: v.voice_id,
      name: v.name,
      language: v.language,
      gender: v.gender,
      preview_audio: v.preview_audio,
      emotion_support: v.emotion_support,
      support_pause: v.support_pause,
      support_locale: v.support_locale,
    }));

  const result = {
    total_voices: (data.voices || []).length,
    matched: voices.length,
    returned: Math.min(voices.length, limit),
    voices: voices.slice(0, limit),
  };

  if (result.matched > limit) {
    result.hint = `Showing ${limit} of ${result.matched}. Narrow with search/language/gender.`;
  }

  return result;
}

export async function listVideos({ limit = 20 } = {}) {
  const data = await request(`${V1}/video.list?limit=${limit}`, {
    headers: headers(false),
  });

  // video.list does not return duration or URLs — call checkVideo(video_id) for those.
  return (data.videos || []).map((v) => ({
    video_id: v.video_id,
    title: v.video_title || null,
    status: v.status,
    type: v.type,
    created_at: v.created_at ? new Date(v.created_at * 1000).toISOString() : null,
  }));
}

export async function getQuota() {
  const data = await request(`${V2}/user/remaining_quota`, {
    headers: headers(false),
  });

  const seconds = data.remaining_quota ?? 0;
  return {
    remaining_quota_seconds: seconds,
    remaining_credits: Math.round((seconds / 60) * 100) / 100,
    details: data.details ?? null,
    note: "HeyGen bills 1 credit per 60s of video. A 30s video costs ~0.5 credits.",
  };
}

// Common presets so callers do not have to guess valid dimensions.
export const DIMENSIONS = {
  "1080p_landscape": { width: 1920, height: 1080 },
  "720p_landscape": { width: 1280, height: 720 },
  "1080p_portrait": { width: 1080, height: 1920 },
  "720p_portrait": { width: 720, height: 1280 },
  square: { width: 1080, height: 1080 },
};

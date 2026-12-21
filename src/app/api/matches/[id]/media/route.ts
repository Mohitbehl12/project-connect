import { ApiError, ok, route } from "@/lib/http";
import { rateLimit } from "@/lib/ratelimit";
import { sendPhoto, sendVideo, sendVoice } from "@/lib/chatMedia";
import { requireMatch } from "@/lib/matches";

/** Sends a photo, voice or video message: multipart form with "file", "kind" (photo | voice | video) and, for voice and video, "ms". */
export const POST = route<{ id: string }>(async ({ req, user, params }) => {
  await rateLimit(`chat-media:${user.id}`, 40, 60 * 60_000);
  // Check membership and size before reading the upload, so nobody can push large bodies into a chat they're not in.
  await requireMatch(params.id, user.id);
  if (Number(req.headers.get("content-length") ?? 0) > 16 * 1024 * 1024) throw new ApiError(413, "That file is too large.", "too_large");
  let form: FormData;
  try { form = await req.formData(); } catch { throw new ApiError(400, "Send the file as form data.", "bad_form"); }
  const file = form.get("file");
  if (!(file instanceof Blob)) throw new ApiError(422, "file: Choose something to send.", "validation");
  const kind = String(form.get("kind") ?? "photo");
  if (file.size > (kind === "video" ? 15 : 10) * 1024 * 1024) throw new ApiError(413, "That file is too large.", "too_large");
  const buf = Buffer.from(await file.arrayBuffer());
  const ms = Number(form.get("ms") ?? 0);
  const msg = kind === "voice" ? await sendVoice(user, params.id, buf, ms) : kind === "video" ? await sendVideo(user, params.id, buf, ms) : await sendPhoto(user, params.id, buf);
  return ok({ id: msg.id, createdAt: msg.createdAt }, 201);
});

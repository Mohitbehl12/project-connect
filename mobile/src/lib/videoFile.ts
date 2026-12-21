/** Web: reads the picked video into a Blob for the upload form. */
export async function appendVideo(form: FormData, asset: { uri: string; mimeType?: string | null }) {
  const blob = await (await fetch(asset.uri)).blob();
  form.append("file", blob, `video.${(asset.mimeType ?? blob.type).includes("webm") ? "webm" : "mp4"}`);
}

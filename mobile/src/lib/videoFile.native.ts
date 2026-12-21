/** iPhone/Android: the picked file is uploaded straight from its path. */
export async function appendVideo(form: FormData, asset: { uri: string; mimeType?: string | null }) {
  const type = asset.mimeType ?? (asset.uri.toLowerCase().endsWith(".mov") ? "video/quicktime" : "video/mp4");
  form.append("file", { uri: asset.uri, name: type === "video/quicktime" ? "video.mov" : "video.mp4", type } as any);
}

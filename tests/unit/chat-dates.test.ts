import { describe, expect, it } from "vitest";
import { STICKERS, STICKER_KEYS, stickerText } from "../../src/lib/stickers";
import { videoType, MAX_VIDEO_MS, MAX_VIDEO_BYTES } from "../../src/lib/chatMedia";
import { placeFor } from "../../src/lib/dates";
import { DATE_KINDS, VIDEO_DATE_PLACE } from "../../src/lib/constants";

const ftyp = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftyp" + brand, "latin1"), Buffer.alloc(8)]);

describe("Stickers", () => {
  it("has 16 friendly stickers, each an emoji and a short line", () => {
    expect(STICKER_KEYS).toHaveLength(16);
    for (const k of STICKER_KEYS) {
      expect(STICKERS[k].line.length).toBeLessThanOrEqual(24);
      expect(stickerText(k)).toBe(`${STICKERS[k].emoji} ${STICKERS[k].line}`);
    }
  });
});

describe("Video messages", () => {
  it("recognises mp4, mov and webm by their bytes, not their name", () => {
    expect(videoType(ftyp("isom"))?.type).toBe("video/mp4");
    expect(videoType(ftyp("qt  "))?.type).toBe("video/quicktime");
    expect(videoType(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(12)]))?.type).toBe("video/webm");
    expect(videoType(Buffer.from("<html><script>alert(1)</script>"))).toBeNull();
    expect(videoType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull(); // a JPEG
  });
  it("keeps videos short and small", () => {
    expect(MAX_VIDEO_MS).toBe(30_000);
    expect(MAX_VIDEO_BYTES).toBe(15 * 1024 * 1024);
  });
});

describe("Video dates", () => {
  it("needs no venue and says where it happens", () => {
    expect(DATE_KINDS.VIDEO).toBe("A video date");
    expect(placeFor("VIDEO", undefined)).toBe(VIDEO_DATE_PLACE);
    expect(placeFor("VIDEO", "my flat")).toBe(VIDEO_DATE_PLACE); // a typed address is never kept for a video date
  });
  it("still asks for a public place for in-person dates", () => {
    expect(() => placeFor("COFFEE", undefined)).toThrow(/public place/);
  });
});

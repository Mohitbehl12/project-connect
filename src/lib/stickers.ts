/** Built-in chat stickers: big, friendly, always safe. Sent as a STICKER message whose text is the sticker's line. */
export const STICKERS = {
  wave: { emoji: "👋", line: "Hi there!" },
  coffee: { emoji: "☕", line: "Coffee sometime?" },
  laugh: { emoji: "😂", line: "Haha!" },
  blush: { emoji: "😊", line: "That made me smile" },
  heart: { emoji: "💖", line: "Aww" },
  fire: { emoji: "🔥", line: "Love that" },
  cheers: { emoji: "🥂", line: "Cheers to that!" },
  thinking: { emoji: "🤔", line: "Hmm, tell me more" },
  wow: { emoji: "🤩", line: "Wow!" },
  night: { emoji: "🌙", line: "Good night" },
  morning: { emoji: "🌞", line: "Good morning!" },
  food: { emoji: "🍕", line: "Food first?" },
  travel: { emoji: "✈️", line: "Let's go somewhere!" },
  music: { emoji: "🎶", line: "Great taste in music" },
  thanks: { emoji: "🙏", line: "Thank you!" },
  hug: { emoji: "🤗", line: "Sending a hug" },
} as const;
export type StickerKey = keyof typeof STICKERS;
export const STICKER_KEYS = Object.keys(STICKERS) as StickerKey[];
export const stickerText = (k: StickerKey) => `${STICKERS[k].emoji} ${STICKERS[k].line}`;

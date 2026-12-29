export type AvatarConfig = {
  color: string;
  emoji: string;
};

export type AvatarColor = {
  id: string;
  label: string;
  hex: string;
  ring: string;
};

export const AVATAR_COLORS: AvatarColor[] = [
  { id: "blue", label: "Blue", hex: "#3B82F6", ring: "#60A5FA" },
  { id: "indigo", label: "Indigo", hex: "#6366F1", ring: "#818CF8" },
  { id: "violet", label: "Violet", hex: "#8B5CF6", ring: "#A78BFA" },
  { id: "cyan", label: "Cyan", hex: "#06B6D4", ring: "#22D3EE" },
  { id: "emerald", label: "Emerald", hex: "#10B981", ring: "#34D399" },
  { id: "amber", label: "Amber", hex: "#F59E0B", ring: "#FBBF24" },
  { id: "rose", label: "Rose", hex: "#F43F5E", ring: "#FB7185" },
  { id: "slate", label: "Slate", hex: "#475569", ring: "#94A3B8" },
];

export const AVATAR_EMOJIS = [
  "🦉",
  "🤖",
  "🧠",
  "⚡",
  "🌙",
  "🛰️",
  "🔷",
  "🦾",
  "✨",
  "🎧",
  "🔥",
  "🌀",
];

export const DEFAULT_AVATAR: AvatarConfig = { color: "blue", emoji: "" };

export function normalizeAvatar(value: unknown): AvatarConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const color = typeof record.color === "string" ? record.color.trim() : "";
  const emoji = typeof record.emoji === "string" ? record.emoji.trim() : "";

  if (!AVATAR_COLORS.some((entry) => entry.id === color)) return null;
  if (emoji && !AVATAR_EMOJIS.includes(emoji)) return null;

  return { color, emoji };
}

export function avatarColor(id?: string | null): AvatarColor {
  return AVATAR_COLORS.find((entry) => entry.id === id) ?? AVATAR_COLORS[0];
}

export function initialsFor(
  name?: string | null,
  email?: string | null
): string {
  const source = (name || "").trim() || (email || "").split("@")[0] || "";
  const words = source.split(/[\s._-]+/).filter(Boolean);

  if (words.length >= 2) {
    return ((words[0]?.[0] ?? "") + (words[1]?.[0] ?? "")).toUpperCase();
  }

  const single = words[0] || "A";
  return single.slice(0, 2).toUpperCase();
}

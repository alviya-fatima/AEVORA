import type { MessageAttachment } from '../types';

/** Shape returned by POST /v1/chat/attachments. */
export interface UploadedChatAttachment {
  id: string;
  filename: string;
  media_type: string;
  size: number;
  kind: 'text' | 'image' | 'binary' | string;
  text: string;
  truncated: boolean;
  note: string;
  image_base64?: string | null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const rounded = value >= 10 ? Math.round(value) : Number(value.toFixed(1));
  return `${rounded} ${units[index]}`;
}

// Image payloads are kept out of localStorage: base64 can easily blow past the
// ~5 MB quota and would break conversation persistence. They live in this
// small in-memory cache for follow-up turns within the current session.
const MAX_CACHED_IMAGES = 8;
const imageCache = new Map<string, string>();

export function cacheAttachmentImage(id: string, base64?: string | null): void {
  if (!base64) return;
  if (imageCache.size >= MAX_CACHED_IMAGES && !imageCache.has(id)) {
    const oldest = imageCache.keys().next().value;
    if (oldest !== undefined) imageCache.delete(oldest);
  }
  imageCache.set(id, base64);
}

export function imagesForAttachments(attachments?: MessageAttachment[]): string[] {
  if (!attachments?.length) return [];
  const images: string[] = [];
  for (const attachment of attachments) {
    if (attachment.kind !== 'image') continue;
    const data = imageCache.get(attachment.id) ?? attachment.imageBase64;
    if (data) images.push(data);
  }
  return images;
}

export function __clearAttachmentImageCacheForTests(): void {
  imageCache.clear();
}

export function toMessageAttachment(uploaded: UploadedChatAttachment): MessageAttachment {
  const attachment: MessageAttachment = {
    id: uploaded.id,
    name: uploaded.filename,
    size: uploaded.size,
    mediaType: uploaded.media_type,
    kind: uploaded.kind as MessageAttachment['kind'],
    text: uploaded.text ?? '',
    truncated: Boolean(uploaded.truncated),
    note: uploaded.note ?? '',
  };
  // Persist only tiny images inline; everything else stays in the cache.
  if (uploaded.image_base64 && uploaded.image_base64.length <= 64 * 1024) {
    attachment.imageBase64 = uploaded.image_base64;
  }
  return attachment;
}

export function formatAttachmentContext(attachments: MessageAttachment[]): string {
  return attachments
    .map((attachment, index) => {
      const lines = [
        `--- Attached file ${index + 1}: ${attachment.name} (${attachment.mediaType || 'unknown type'}, ${formatBytes(attachment.size)}) ---`,
      ];
      if (attachment.text) {
        lines.push('[Extracted content]', attachment.text);
      }
      if (attachment.kind === 'image') {
        lines.push(
          '[Image attachment: the image is included with this message for vision-capable models.]',
        );
      }
      if (attachment.note) {
        lines.push(`[Note] ${attachment.note}`);
      }
      if (!attachment.text && attachment.kind !== 'image' && !attachment.note) {
        lines.push('[No readable text content.]');
      }
      return lines.join('\n');
    })
    .join('\n\n');
}

export function withAttachmentContext(content: string, attachments?: MessageAttachment[]): string {
  if (!attachments || attachments.length === 0) return content;
  const context = formatAttachmentContext(attachments);
  const body = content.trim();
  return body
    ? `${body}\n\n[The user attached these files]\n${context}\n[End of attached files]`
    : `[The user attached these files without an accompanying message]\n${context}\n[End of attached files]`;
}

export function displayContentForAttachments(content: string, attachments?: MessageAttachment[]): string {
  const trimmed = content.trim();
  if (trimmed) return trimmed;
  const count = attachments?.length ?? 0;
  if (count === 0) return content;
  return count === 1 ? 'Sent a file' : `Sent ${count} files`;
}

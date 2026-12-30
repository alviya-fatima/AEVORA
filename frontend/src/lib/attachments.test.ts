import { afterEach, describe, expect, it } from 'vitest';
import {
  __clearAttachmentImageCacheForTests,
  cacheAttachmentImage,
  displayContentForAttachments,
  formatAttachmentContext,
  formatBytes,
  imagesForAttachments,
  toMessageAttachment,
  withAttachmentContext,
} from './attachments';
import type { UploadedChatAttachment } from './attachments';
import type { MessageAttachment as StoredAttachment } from '../types';

afterEach(() => {
  __clearAttachmentImageCacheForTests();
});

function uploaded(overrides: Partial<UploadedChatAttachment> = {}): UploadedChatAttachment {
  return {
    id: 'att-1',
    filename: 'report.pdf',
    media_type: 'application/pdf',
    size: 2048,
    kind: 'text',
    text: 'Quarterly revenue grew 12%.',
    truncated: false,
    note: '',
    image_base64: null,
    ...overrides,
  };
}

describe('formatBytes', () => {
  it('formats byte ranges compactly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(25 * 1024 * 1024)).toBe('25 MB');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });
});

describe('attachment context', () => {
  it('includes attachment metadata, extracted text and notes', () => {
    const attachments: StoredAttachment[] = [
      toMessageAttachment(uploaded()),
      toMessageAttachment(
        uploaded({
          id: 'att-2',
          filename: 'photo.png',
          media_type: 'image/png',
          size: 4096,
          kind: 'image',
          text: '',
          note: 'Image sent to vision-capable models.',
        }),
      ),
    ];

    const context = formatAttachmentContext(attachments);
    expect(context).toContain('report.pdf');
    expect(context).toContain('Quarterly revenue grew 12%.');
    expect(context).toContain('photo.png');
    expect(context).toContain('vision-capable models');
  });

  it('returns plain content unchanged when there are no attachments', () => {
    expect(withAttachmentContext('hello', undefined)).toBe('hello');
    expect(withAttachmentContext('hello', [])).toBe('hello');
  });

  it('wraps the user message and extracted content together', () => {
    const wrapped = withAttachmentContext('Summarize this', [toMessageAttachment(uploaded())]);
    expect(wrapped).toMatch(/^Summarize this\n\n\[The user attached these files\]/);
    expect(wrapped).toContain('Quarterly revenue grew 12%.');
    expect(wrapped).toMatch(/\[End of attached files\]$/);
  });

  it('handles files sent without a text message', () => {
    const wrapped = withAttachmentContext('   ', [toMessageAttachment(uploaded())]);
    expect(wrapped).toMatch(/^\[The user attached these files without an accompanying message\]/);
  });

  it('falls back to a readable label for file-only messages', () => {
    expect(displayContentForAttachments('  ', undefined)).toBe('  ');
    expect(displayContentForAttachments('', [toMessageAttachment(uploaded())])).toBe('Sent a file');
    expect(
      displayContentForAttachments('', [
        toMessageAttachment(uploaded()),
        toMessageAttachment(uploaded({ id: 'att-2', filename: 'b.txt' })),
      ]),
    ).toBe('Sent 2 files');
    expect(displayContentForAttachments(' hi ', [toMessageAttachment(uploaded())])).toBe('hi');
  });
});

describe('image handling', () => {
  it('persists only tiny images inline and keeps larger images in memory', () => {
    const small = toMessageAttachment(
      uploaded({ id: 'small', kind: 'image', text: '', image_base64: 'c21hbGw=' }),
    );
    const large = toMessageAttachment(
      uploaded({
        id: 'large',
        kind: 'image',
        text: '',
        image_base64: 'a'.repeat(64 * 1024 + 1),
      }),
    );

    expect(small.imageBase64).toBe('c21hbGw=');
    expect(large.imageBase64).toBeUndefined();
  });

  it('only collects image payloads for image attachments', () => {
    const image = toMessageAttachment(
      uploaded({ id: 'img', kind: 'image', text: '', image_base64: undefined }),
    );
    const text = toMessageAttachment(uploaded({ id: 'txt' }));

    expect(imagesForAttachments([text, image])).toEqual([]);

    cacheAttachmentImage('img', 'aGVsbG8=');
    expect(imagesForAttachments([text, image])).toEqual(['aGVsbG8=']);
  });

  it('evicts the oldest cached image after eight entries', () => {
    const attachments: StoredAttachment[] = [];
    for (let i = 0; i < 9; i += 1) {
      const id = `img-${i}`;
      cacheAttachmentImage(id, `payload-${i}`);
      attachments.push(
        toMessageAttachment(uploaded({ id, kind: 'image', text: '', image_base64: null })),
      );
    }

    const images = imagesForAttachments(attachments);
    expect(images).toHaveLength(8);
    expect(images).not.toContain('payload-0');
    expect(images).toContain('payload-8');
  });
});

import sanitizeHtml from 'sanitize-html';

const ALLOWED_TAGS = [
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's',
  'code', 'pre', 'ul', 'ol', 'li', 'blockquote', 'a',
];

export const MAX_HTML_BYTES = 10 * 1024; // 10 KB
export const MAX_TEXT_CHARS = 5000;
const BAD_WORDS_REGEX = /\b(dm|vcl|clgt|fuck|shit|bitch)\b/i;

export function sanitizeRichContent(rawHtml) {
  return sanitizeHtml(rawHtml, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      a: ['href', 'target', 'rel'],
    },
    allowedSchemes: ['http', 'https'],
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: {
          ...attribs,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
      }),
    },
  });
}

export function stripHtml(html) {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).trim();
}

export function validateAndSanitizeMessage(rawContent, hasImage) {
  const html = typeof rawContent === 'string' ? rawContent : '';
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
    return { ok: false, error: 'Nội dung vượt quá giới hạn 10 KB' };
  }

  const cleanHtml = sanitizeRichContent(html);
  const plainText = stripHtml(cleanHtml);

  if (plainText.length > MAX_TEXT_CHARS) {
    return { ok: false, error: `Văn bản vượt quá ${MAX_TEXT_CHARS} ký tự` };
  }

  if (plainText.length === 0 && !hasImage) {
    return { ok: false, error: 'Tin nhắn không được để trống' };
  }

  if (BAD_WORDS_REGEX.test(plainText)) {
    return { ok: false, error: 'Tin nhắn chứa ngôn ngữ không phù hợp' };
  }

  return { ok: true, cleanHtml, plainText };
}

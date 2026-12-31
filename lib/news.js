'use strict';

/** Store file metadata only. Never expose signed download URLs or credentials. */
function normalizeAttachments(raw) {
  if (!Array.isArray(raw)) return [];

  const unique = new Map();

  for (const file of raw) {
    if (!file || typeof file !== 'object' || !/^\d+$/.test(String(file.id ?? ''))) continue;

    const id = String(file.id);
    if (unique.has(id)) continue;

    const name = typeof file.name === 'string' ? file.name : '';
    const extension = typeof file.extension === 'string'
      ? file.extension.replace(/^\./, '').toLowerCase()
      : (name.split('.').length > 1 ? name.split('.').pop().toLowerCase() : '');

    const type = typeof file.type === 'string' ? file.type : '';
    const fileType = typeof file.file_type === 'string' ? file.file_type : '';

    const size = file.size != null &&
      Number.isSafeInteger(Number(file.size)) &&
      Number(file.size) >= 0
      ? Number(file.size)
      : null;

    const meta = file.meta;
    const hasDownloadReference = [
      meta?.download_uri,
      meta?.uri,
      meta?.temp_uri
    ].some(value => typeof value === 'string' && value.trim().length > 0);

    unique.set(id, {
      id,
      name,
      extension,
      type,
      file_type: fileType,
      size,
      is_pdf: extension === 'pdf' || /\.pdf$/i.test(name) ||
        [type, fileType].some(value => value.toLowerCase() === 'application/pdf'),
      has_download_reference: hasDownloadReference
    });
  }

  return [...unique.values()];
}

/** Only data required for the widget; never copy credentials or auth headers. */
function normalizeNews(entries) {
  if (!Array.isArray(entries)) return [];
  const unique = new Map();
  for (const raw of entries) {
    if (!raw || raw.id == null || !/^\d+$/.test(String(raw.id))) continue;
    const id = String(raw.id);
    if (unique.has(id)) continue;
    const user = raw.user && typeof raw.user === 'object' ? raw.user : {};
    const sender = [user.firstname, user.lastname].filter(v => typeof v === 'string').join(' ');
    const attachments = normalizeAttachments(raw.attachments);
    unique.set(id, {
      id,
      title: String(raw.title || ''),
      content: String(raw.content || ''),
      published_at: raw.published_at == null ? '' : String(raw.published_at),
      sender,
      has_attachments: Boolean(raw.has_attachments) || attachments.length > 0,
      attachments
    });
  }
  return [...unique.values()];
}

function parseSeenIds(value) {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return new Set(Array.isArray(parsed) ? parsed.filter(id => /^\d+$/.test(String(id))).map(String) : []);
  } catch (_) {
    return new Set();
  }
}

module.exports = { normalizeNews, parseSeenIds };

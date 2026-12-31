'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeNews } = require('../lib/news');

test('attachment list overrides false has_attachments and exposes safe metadata', () => {
  const article = normalizeNews([{
    id: 1,
    title: 'Example',
    has_attachments: false,
    attachments: [{
      id: 7,
      name: 'Parent letter.PDF',
      extension: 'PDF',
      type: 'application/pdf',
      size: 1024,
      meta: {
        uri: 'https://example.invalid/path?secret=synthetic',
        temp_uri: 'example-token'
      }
    }]
  }])[0];

  assert.equal(article.has_attachments, true);
  assert.deepEqual(article.attachments, [{
    id: '7',
    name: 'Parent letter.PDF',
    extension: 'pdf',
    type: 'application/pdf',
    file_type: '',
    size: 1024,
    is_pdf: true,
    has_download_reference: true
  }]);

  assert.doesNotMatch(
    JSON.stringify(article),
    /example-token|synthetic|download_uri|temp_uri/
  );
});

test('older responses without attachment list stay compatible', () => {
  const [a, b] = normalizeNews([
    { id: 1, has_attachments: true },
    { id: 2 }
  ]);

  assert.equal(a.has_attachments, true);
  assert.deepEqual(a.attachments, []);
  assert.equal(b.has_attachments, false);
  assert.deepEqual(b.attachments, []);
});

test('handles invalid and duplicate attachment records', () => {
  const result = normalizeNews([{
    id: 1,
    attachments: [
      null,
      { id: 'bad' },
      { id: 8, name: 'notice.png', size: -10, other: 'private' },
      { id: 8, name: 'duplicate.pdf' },
      { id: 9, name: 'document.pdf' }
    ]
  }])[0];

  assert.deepEqual(result.attachments.map(x => x.id), ['8', '9']);
  assert.equal(result.attachments[0].is_pdf, false);
  assert.equal(result.attachments[0].size, null);
  assert.equal(result.attachments[1].is_pdf, true);
  assert.equal(result.attachments[1].has_download_reference, false);

  assert.doesNotMatch(JSON.stringify(result), /private|duplicate/);
});

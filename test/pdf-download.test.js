'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { requirePdfDownloadsEnabled, parseCommand, getReferences, downloadPdf, savePdfScratch } = require('../lib/pdf-download');
const pdf = Buffer.from('%PDF-1.7\nminimal test fixture\n%%EOF');
const ref = 'https://api.sdui.app/v1/files/1';
const mock = (body = pdf, headers = { 'content-type': 'application/pdf' }) =>
  new Response(body, { status: 200, headers });
const entry = { id: 1, attachments: [
  { id: 2, name: 'notice.pdf', meta: { download_uri: ref, temp_uri: 'https://sdui.app/file?private=test' } },
  { id: 3, name: 'image.png', meta: { download_uri: ref } }
] };

test('PDF downloads require explicit per-instance opt-in', () => {
  for (const config of [undefined, {}, {downloadNewsPdfs:false}, {downloadNewsPdfs:'true'}]) {
    assert.throws(() => requirePdfDownloadsEnabled(config), {code:'download_disabled'});
  }
  assert.doesNotThrow(() => requirePdfDownloadsEnabled({downloadNewsPdfs:true}));
});

test('only numeric IDs and bounded input are accepted', () => {
  assert.deepEqual(parseCommand('{"newsId":"1","attachmentId":"2"}'), {newsId:'1', attachmentId:'2'});
  for (const value of ['{}', 'null', 'bad', '{"newsId":"1","attachmentId":"../file"}', 'x'.repeat(201)]) {
    assert.throws(() => parseCommand(value), {code:'invalid_command'});
  }
});

test('references come from a PDF in the current authenticated news feed only', () => {
  assert.deepEqual(getReferences([entry], {newsId:'1', attachmentId:'2'}), [ref, 'https://sdui.app/file?private=test']);
  assert.throws(() => getReferences([entry], {newsId:'2', attachmentId:'2'}), {code:'pdf_not_found'});
  assert.throws(() => getReferences([entry], {newsId:'1', attachmentId:'3'}), {code:'pdf_not_found'});
});

test('valid PDF and bearer on the API only', async () => {
  const calls = [];
  const result = await downloadPdf(ref, 'test', { fetchImpl: async (url, opts) => {
    calls.push([url, opts.headers]);
    if (calls.length === 1) return new Response(null, {status:302, headers:{location:'https://sdui.app/file'}});
    return mock();
  }});
  assert.deepEqual(result, pdf);
  assert.equal(calls[0][1].Authorization, 'Bearer test');
  assert.equal(calls[1][1].Authorization, undefined);
});

test('unverified and non-HTTPS locations are never requested', async () => {
  for (const url of ['http://api.sdui.app/v1/file','https://api.sdui.app.evil.test/v1/file',
    'https://evil.test/file','http://127.0.0.1/file','https://user:pass@api.sdui.app/v1/file',
    'https://api.sdui.app:443/other']) {
    await assert.rejects(downloadPdf(url, 'test', {fetchImpl: () => assert.fail('unexpected fetch')}),
      {code:'unverified_download_origin'});
  }
});

test('untrusted redirect is blocked before issuing a second request', async () => {
  let calls = 0;
  await assert.rejects(downloadPdf(ref, 'test', {fetchImpl: async () => {
    calls++;
    return new Response(null, {status:302, headers:{location:'https://evil.test/file?secret=test'}});
  }}), {code:'unverified_download_origin'});
  assert.equal(calls,1);
});

test('rejects non-PDF content and fake PDF content', async () => {
  await assert.rejects(downloadPdf(ref, 'test', {fetchImpl: async()=>mock('html', {'content-type':'text/html'})}), {code:'not_pdf'});
  await assert.rejects(downloadPdf(ref, 'test', {fetchImpl: async()=>mock('html')}), {code:'not_pdf'});
});

test('enforces declared and streamed size limits', async () => {
  await assert.rejects(downloadPdf(ref, 'test', {maxBytes:10, fetchImpl: async()=>mock(pdf, {
    'content-type':'application/pdf', 'content-length':'100'
  })}), {code:'too_large'});
  await assert.rejects(downloadPdf(ref, 'test', {maxBytes:10, fetchImpl: async()=>mock()}), {code:'too_large'});
});

test('sanitizes network failures and honors timeout', async () => {
  await assert.rejects(downloadPdf(ref, 'test', {fetchImpl: async()=>{ throw Error('private URL with secret'); }}), {code:'download_failed'});
  await assert.rejects(downloadPdf(ref, 'test', {timeoutMs:5, fetchImpl: async(_url, opts)=>new Promise((_, reject)=>{
    opts.signal.addEventListener('abort', ()=>reject(Error('aborted')), {once:true});
  })}), {code:'timeout'});
});

test('scratch storage replaces the previous file and creates a private per-instance file', async () => {
  const calls = [];
  const adapter = {
    namespace: 'sdui.1',
    fileExistsAsync: async (...args) => { calls.push(['exists', ...args]); return true; },
    unlinkAsync: async (...args) => { calls.push(['unlink', ...args]); },
    writeFileAsync: async (...args) => { calls.push(['write', ...args]); }
  };
  assert.equal(await savePdfScratch(adapter, pdf), 'sdui.1.attachments/current.pdf');
  assert.deepEqual(calls, [
    ['exists','sdui.1.attachments','current.pdf'],
    ['unlink','sdui.1.attachments','current.pdf'],
    ['write','sdui.1.attachments','current.pdf',pdf,{
      mode:0x600,user:'system.user.admin',group:'system.group.administrator',mimeType:'application/pdf'
    }]
  ]);
  adapter.unlinkAsync = async () => { throw Error('cannot delete'); };
  adapter.writeFileAsync = async () => assert.fail('must not proceed after failed cleanup');
  await assert.rejects(savePdfScratch(adapter,pdf), /cannot delete/);
});

test('blocked origin diagnostic excludes path, query, credentials and fragment', async () => {
  const neverFetch = () => assert.fail('unverified destinations must not be fetched');
  await assert.rejects(downloadPdf('https://files.example.test/private?token=SECRET#fragment', 'secret', {fetchImpl:neverFetch}), e => {
    assert.equal(e.code,'unverified_download_origin');
    assert.deepEqual(e.diagnostic,{stage:'reference',reason:'origin_not_allowlisted',origin:'https://files.example.test'});
    assert.equal(JSON.stringify(e).includes('SECRET'),false);
    return true;
  });
  await assert.rejects(downloadPdf('https://user:password@files.example.test/private', 'secret', {fetchImpl:neverFetch}), e => {
    assert.deepEqual(e.diagnostic,{stage:'reference',reason:'embedded_credentials'});
    return true;
  });
  await assert.rejects(downloadPdf('https://api.sdui.app/private?secret=x', 'secret', {fetchImpl:neverFetch}), e => {
    assert.deepEqual(e.diagnostic,{stage:'reference',reason:'api_path_not_allowlisted',origin:'https://api.sdui.app'});
    return true;
  });
  await assert.rejects(downloadPdf(ref,'secret',{fetchImpl:async()=>new Response(null,{status:302,headers:{location:'https://cdn.example.test/path?secret=x'}})}), e => {
    assert.deepEqual(e.diagnostic,{stage:'redirect',reason:'origin_not_allowlisted',origin:'https://cdn.example.test'});
    return true;
  });
});

test('verified OVH storage URL works without bearer or arbitrary OVH host access', async () => {
  const origin = 'https://s3.de.io.cloud.ovh.net';
  const address = origin + '/bucket/file.pdf?signature=synthetic';
  const result = await downloadPdf(address,'private-token',{fetchImpl:async(url, opts)=>{
    assert.equal(url,address);
    assert.equal(opts.headers.Authorization,undefined);
    assert.equal(opts.redirect,'manual');
    return mock(pdf,{'content-type':'binary/octet-stream'});
  }});
  assert.deepEqual(result,pdf);
  await assert.rejects(downloadPdf('https://other.de.io.cloud.ovh.net/file','secret',{
    fetchImpl:()=>assert.fail('unverified origin')
  }), {code:'unverified_download_origin'});
  let calls=0;
  await assert.rejects(downloadPdf(address,'secret',{fetchImpl:async()=>{
    calls++;
    return new Response(null,{status:302,headers:{location:ref}});
  }}), {code:'unverified_download_origin'});
  assert.equal(calls,1);
});

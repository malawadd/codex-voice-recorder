import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdtemp, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listVoices, probeCodex } from './engine/codex-voice.mjs';
import { cleanText, MAX_TEXT_CHARACTERS, normalizeVoice, recordNarration } from './narration.mjs';

const builtUi = fileURLToPath(new URL('./build/', import.meta.url));
const types = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
]);
const maxBody = 160 * 1024;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Send an application/json request.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length <= maxBody) chunks.push(chunk);
  }
  if (length > maxBody) throw new HttpError(413, 'The script is too large.');
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (result === null || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch { throw new HttpError(400, 'Send a valid JSON object.'); }
}

function transfer(response, path, initial, last) {
  const stream = createReadStream(path, initial === undefined ? undefined : { start: initial, end: last });
  response.once('close', () => stream.destroy());
  stream.once('error', () => response.destroy());
  stream.pipe(response);
}

function byteRange(header, length) {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(length - 1, Number(match[2])) : length - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start < length && end >= start ? { start, end } : null;
}

function sendAudio(request, response, job, disposition) {
  const headers = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
    'Content-Disposition': disposition === 'download' ? `attachment; filename="${job.filename}"` : 'inline' };
  if (!request.headers.range) {
    response.writeHead(200, { ...headers, 'Content-Length': job.bytes });
    if (request.method === 'HEAD') response.end();
    else transfer(response, job.path);
    return;
  }
  const range = byteRange(request.headers.range, job.bytes);
  if (!range) {
    response.writeHead(416, { 'Content-Range': `bytes */${job.bytes}` });
    response.end();
    return;
  }
  const { start, end } = range;
  response.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${job.bytes}` });
  if (request.method === 'HEAD') response.end();
  else transfer(response, job.path, start, end);
}

function fileName(title) {
  const stem = (typeof title === 'string' ? title : '').trim().replace(/\.wav$/i, '')
    .replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 70);
  return `${stem || 'voice-recording'}.wav`;
}

export async function createRecorderServer({ ui = builtUi, probe = probeCodex, voices = listVoices, record = recordNarration } = {}) {
  const root = resolve(ui);
  await access(join(root, 'index.html')).catch(() => { throw new Error('The studio UI is missing. Run npm run build from the source folder.'); });
  const temp = await mkdtemp(join(tmpdir(), 'codex-voice-recorder-'));
  const lifetime = new AbortController();
  const jobs = new Map();
  const audioFiles = new Set();
  let activeJob;
  let activePromise;
  let statusRead;

  function readStatus() {
    if (!statusRead) statusRead = (async () => {
      const status = await probe({ signal: lifetime.signal });
      const empty = { ...status, voices: [], defaultVoice: null, maxTextCharacters: MAX_TEXT_CHARACTERS };
      if (!status.available || !status.signedIn) return empty;
      try {
        const { voices: list, defaultVoice, version } = await voices({ signal: lifetime.signal });
        return { ...empty, voices: list, defaultVoice, voiceProtocol: version };
      }
      catch (error) { return { ...empty, error: error.message, voiceVersionSupported: false }; }
    })().finally(() => { statusRead = undefined; });
    return statusRead;
  }

  function jobView(job) {
    const { id, state, phase, completedSegments, totalSegments, error, durationSeconds, transcript, filename } = job;
    return { id, state, phase, completedSegments, totalSegments, error, durationSeconds, transcript, filename,
      audioUrl: state === 'ready' ? `/api/jobs/${id}/audio` : undefined };
  }

  async function pruneJobs() {
    for (const [id, job] of jobs) {
      if (jobs.size < 3) break;
      jobs.delete(id);
      if (job.path) {
        try { await rm(job.path, { force: true }); audioFiles.delete(job.path); } catch { /* A download can hold a Windows file open. */ }
      }
    }
  }

  async function run(job, script, choice) {
    job.state = 'recording';
    let path;
    try {
      const result = await record(script, { voice: choice, signal: job.abort.signal,
        onProgress(progress) { if (job.state !== 'cancelled') Object.assign(job, progress); } });
      if (job.state === 'cancelled') return;
      path = join(temp, `${job.id}.wav`);
      audioFiles.add(path);
      await writeFile(path, result.wav, { flag: 'wx' });
      if (job.state === 'cancelled') return;
      Object.assign(job, { state: 'ready', phase: 'ready', path, bytes: result.wav.length,
        durationSeconds: result.durationSeconds, transcript: result.transcript });
    } catch (error) {
      if (job.state !== 'cancelled') Object.assign(job, { state: 'failed', phase: 'failed', error: error.message });
    } finally {
      if (path && job.state !== 'ready') {
        try { await rm(path, { force: true }); audioFiles.delete(path); } catch { /* Try again on shutdown. */ }
      }
      activeJob = undefined;
      activePromise = undefined;
    }
  }

  async function route(request, response) {
    const host = request.headers.host;
    const port = server.address().port;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new HttpError(403, 'Open the app from its local launcher.');
    const origin = `http://${host}`;
    if ((request.headers.origin && request.headers.origin !== origin) ||
        ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) {
      throw new HttpError(403, 'This app only accepts requests from its own window.');
    }
    const url = new URL(request.url, origin);
    if (url.origin !== origin) throw new HttpError(403, 'Open the app from its local launcher.');
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === '/api/status' && request.method === 'GET') return sendJson(response, 200, await readStatus());
    if (pathname === '/api/jobs' && request.method === 'POST') {
      const { text, voice, title } = await readJson(request);
      let script, choice;
      try { script = cleanText(text); choice = normalizeVoice(voice); } catch (error) { throw new HttpError(400, error.message); }
      if (activeJob) throw new HttpError(409, 'A recording is already running.');
      const job = { id: randomUUID(), state: 'queued', phase: 'preparing', completedSegments: 0, totalSegments: 0,
        filename: fileName(title), abort: new AbortController() };
      activeJob = job;
      await pruneJobs();
      jobs.set(job.id, job);
      sendJson(response, 202, jobView(job));
      activePromise = run(job, script, choice);
      return;
    }

    const match = /^\/api\/jobs\/([a-f0-9-]{36})(\/audio)?$/u.exec(pathname);
    if (match) {
      const job = jobs.get(match[1]);
      if (!job) throw new HttpError(404, 'This recording is no longer in the session.');
      if (match[2]) {
        if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'Use GET to read the recording.');
        if (job.state !== 'ready') throw new HttpError(409, 'The recording is not ready.');
        return sendAudio(request, response, job, url.searchParams.has('download') ? 'download' : 'inline');
      }
      if (request.method === 'GET') return sendJson(response, 200, jobView(job));
      if (request.method === 'DELETE') {
        if (job === activeJob && ['queued', 'recording'].includes(job.state)) {
          job.state = 'cancelled';
          job.phase = 'cancelled';
          job.abort.abort();
        }
        return sendJson(response, 200, jobView(job));
      }
      throw new HttpError(405, 'This operation is unavailable.');
    }

    if (pathname.startsWith('/api/') || !['GET', 'HEAD'].includes(request.method) || /[\u0000\\]/u.test(pathname)) {
      throw new HttpError(404, 'This page is unavailable.');
    }
    const path = resolve(root, pathname === '/' ? 'index.html' : `.${pathname}`);
    const rel = relative(root, path);
    if (rel === '..' || rel.startsWith(`..${sep}`)) throw new HttpError(404, 'This page is unavailable.');
    const type = types.get(extname(path));
    const info = type ? await stat(path).catch(() => null) : null;
    if (!info?.isFile()) throw new HttpError(404, 'This page is unavailable.');
    response.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size,
      'Cache-Control': pathname.startsWith('/_app/immutable/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
    if (request.method === 'HEAD') response.end();
    else transfer(response, path);
  }

  const server = createServer({ requestTimeout: 15000, maxHeaderSize: 8192 }, (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; object-src 'none'");
    void route(request, response).catch((error) => {
      if (response.headersSent || response.destroyed) { response.destroy(); return; }
      const status = error.status ?? (error instanceof URIError ? 400 : 500);
      sendJson(response, status, { error: status === 500 ? 'The local recorder could not complete that request.' : error.message });
    });
  });
  server.once('close', () => {
    lifetime.abort();
    activeJob?.abort.abort();
    void (async () => {
      await activePromise;
      await Promise.allSettled([...audioFiles].map((path) => rm(path, { force: true })));
      await rmdir(temp).catch(() => {});
    })();
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const server = await createRecorderServer();
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
    server.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      console.log(`Voice Recorder is open at ${url}`);
      if (process.argv.includes('--open')) {
        const launch = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] :
          process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
        const browser = spawn(...launch, { windowsHide: true, stdio: 'ignore', detached: process.platform !== 'win32' });
        browser.on('error', () => console.log('Open the local address above in a browser.'));
        browser.unref();
      }
    });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

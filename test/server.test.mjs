import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createRecorderServer } from '../server.mjs';

test('loopback studio status, recording exclusivity, cancellation and WAV download', async (t) => {
  const ui = await mkdtemp(join(tmpdir(), 'recorder-test-'));
  await writeFile(join(ui, 'index.html'), '<title>Recorder fixture</title>');
  const wav = Buffer.from('RIFF____WAVEtest audio');
  const server = await createRecorderServer({
    ui,
    probe: async () => ({ available: true, signedIn: true, authMode: 'chatgpt', browserAvailable: true, version: 'codex-fixture' }),
    voices: async () => ({ voices: ['juniper'], defaultVoice: null, version: 'v3' }),
    record: async (transcript, { voice, signal, onProgress }) => {
      assert.equal(voice, 'juniper');
      onProgress({ phase: 'capturing', completedSegments: 0, totalSegments: 1 });
      if (transcript === 'Wait.') await delay(10000, null, { signal });
      onProgress({ phase: 'joining', completedSegments: 1, totalSegments: 1 });
      return { wav, transcript, durationSeconds: 1 };
    },
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(ui, { recursive: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const get = (path, options) => fetch(`${url}${path}`, options);
  const start = (text, origin = url) => get('/api/jobs', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ text, voice: 'juniper', title: 'My take.wav' }) });
  const body = async (response, code) => {
    const data = await response.json();
    assert.equal(response.status, code, JSON.stringify(data));
    return data;
  };

  assert.deepEqual((await body(await get('/api/status'), 200)).voices, ['juniper']);
  await body(await start('Do something.', 'https://example.com'), 403);
  const cancelled = await body(await start('Wait.'), 202);
  await body(await start('Busy.'), 409);
  const cancelledJob = await body(await get(`/api/jobs/${cancelled.id}`, { method: 'DELETE' }), 200);
  assert.equal(cancelledJob.state, 'cancelled');
  await body(await get(`/api/jobs/${cancelled.id}/audio`), 409);

  const job = await body(await start('Read this.'), 202);
  let view;
  for (let count = 0; count < 25; count++) {
    view = await body(await get(`/api/jobs/${job.id}`), 200);
    if (view.state === 'ready') break;
    await delay(20);
  }
  assert.equal(view.state, 'ready');
  assert.equal(view.transcript, 'Read this.');
  const download = await get(`${view.audioUrl}?download=1`);
  assert.equal(download.headers.get('content-disposition'), 'attachment; filename="My-take.wav"');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), wav);
  const partial = await get(view.audioUrl, { headers: { Range: 'bytes=0-3' } });
  assert.equal(partial.status, 206);
  assert.equal(await partial.text(), 'RIFF');
});

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);
const engine = new URL('../engine/codex-voice.mjs', import.meta.url).href;
const windows = { skip: process.platform !== 'win32' && 'Windows npm shim test' };

const mockCodex = `
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

const config = JSON.parse(readFileSync(join(__dirname, 'mock.json'), 'utf8'));
const command = process.argv.slice(2).join(' ');
if (command === '--version') {
  console.log('codex-cli ' + config.version);
} else if (command === 'login status') {
  console.log('Logged in using ChatGPT');
} else if (command === 'app-server --listen stdio://') {
  const lines = createInterface({ input: process.stdin });
  let ready = false;
  lines.on('line', line => {
    const request = JSON.parse(line);
    if (request.method === 'initialized') {
      ready = true;
      return;
    }
    if (request.method === 'initialize' && request.params.capabilities.experimentalApi) {
      console.log(JSON.stringify({ id: request.id, result: {} }));
    } else if (ready && request.method === 'thread/realtime/listVoices') {
      console.log(JSON.stringify({ id: request.id, result: { voices: config.voices } }));
    } else {
      console.log(JSON.stringify({ id: request.id, error: { code: -32601, message: 'Unexpected mock request' } }));
    }
  });
} else {
  process.exitCode = 64;
}
`;

async function npmFixture(t, config, { fallback = false, brokenFirstExecutable = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'codex voice discovery '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const appData = join(root, 'AppData', 'Roaming');
  const localAppData = join(root, 'AppData', 'Local');
  const shimDir = fallback ? join(appData, 'npm') : join(root, 'npm-shims');
  const firstPath = join(root, 'first-on-path');
  const bin = join(shimDir, 'node_modules', '@openai', 'codex', 'bin');
  await Promise.all([mkdir(bin, { recursive: true }), mkdir(firstPath)]);
  const configPath = join(bin, 'mock.json');
  await Promise.all([
    writeFile(join(shimDir, 'codex.cmd'), '@echo off\r\nexit /b 99\r\n'),
    writeFile(join(bin, 'codex.js'), mockCodex),
    writeFile(configPath, JSON.stringify(config)),
  ]);
  if (brokenFirstExecutable) await writeFile(join(firstPath, 'codex.exe'), 'This file is not a Windows executable.');
  const path = fallback ? firstPath : [firstPath, shimDir].join(delimiter);
  return { root, configPath, appData, localAppData, path };
}

async function exerciseDiscovery(fixture, statements) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:systemroot|windir|systemdrive|temp|tmp)$/i.test(key)));
  Object.assign(env, { PATH: fixture.path, APPDATA: fixture.appData, LOCALAPPDATA: fixture.localAppData });
  const source = `import { probeCodex, listVoices } from ${JSON.stringify(engine)};\n${statements}`;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', source], {
    cwd: fixture.root, env, timeout: 25_000, windowsHide: true,
  });
  return JSON.parse(stdout);
}

test('discovers an npm-installed Windows Codex CLI and refreshes its version and voice catalog', windows, async t => {
  const fixture = await npmFixture(t, { version: '0.117.2', voices: { v3: ['spruce', 'juniper'], defaultV3: 'not-advertised' } },
    { brokenFirstExecutable: true });
  const update = { version: '0.221.0-alpha.7', voices: { v3: ['ember'], defaultV3: 'ember' } };
  const result = await exerciseDiscovery(fixture, `
    import { writeFile } from 'node:fs/promises';
    const first = { status: await probeCodex(), listing: await listVoices() };
    await writeFile(${JSON.stringify(fixture.configPath)}, ${JSON.stringify(JSON.stringify(update))});
    const second = { status: await probeCodex(), listing: await listVoices() };
    console.log(JSON.stringify({ first, second }));
  `);

  assert.equal(result.first.status.available, true);
  assert.equal(result.first.status.signedIn, true);
  assert.equal(result.first.status.authMode, 'chatgpt');
  assert.equal(result.first.status.version, 'codex-cli 0.117.2');
  assert.deepEqual(result.first.listing, { voices: ['spruce', 'juniper'], defaultVoice: null, version: 'v3' });
  assert.equal(result.second.status.version, 'codex-cli 0.221.0-alpha.7');
  assert.deepEqual(result.second.listing, { voices: ['ember'], defaultVoice: 'ember', version: 'v3' });
});

test('finds the Windows npm global install when the launcher PATH has no Codex command', windows, async t => {
  const fixture = await npmFixture(t, { version: '0.213.3', voices: { v3: ['vale'] } }, { fallback: true });
  const result = await exerciseDiscovery(fixture, `
    const status = await probeCodex();
    const listing = await listVoices();
    console.log(JSON.stringify({ status, listing }));
  `);

  assert.equal(result.status.available, true);
  assert.equal(result.status.version, 'codex-cli 0.213.3');
  assert.deepEqual(result.listing, { voices: ['vale'], defaultVoice: null, version: 'v3' });
});

test('a newer Windows CLI without the V3 catalog reports the missing feature', windows, async t => {
  const fixture = await npmFixture(t, { version: '100.0.0', voices: { v2: ['marin'], defaultV2: 'marin' } });
  const result = await exerciseDiscovery(fixture, `
    const status = await probeCodex();
    const code = await listVoices().then(() => null, error => error.code);
    console.log(JSON.stringify({ status, code }));
  `);

  assert.equal(result.status.version, 'codex-cli 100.0.0');
  assert.equal(result.status.signedIn, true);
  assert.equal(result.code, 'VOICE_CATALOG_UNAVAILABLE');
});

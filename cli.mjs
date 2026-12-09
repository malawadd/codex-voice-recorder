import { createHash } from 'node:crypto';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { listVoices, probeCodex } from './engine/codex-voice.mjs';
import { cleanText, MAX_TEXT_CHARACTERS, normalizeVoice, recordNarration } from './narration.mjs';

const abort = new AbortController();
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => abort.abort(new Error('Recording cancelled.')));
const usage = `Codex Voice Recorder

  node cli.mjs status
  node cli.mjs voices
  node cli.mjs record --file script.txt --out take.wav [--voice juniper]

Use --text for a short inline script. Omit --voice to use the CLI default.
The recorder saves a WAV and a JSON transcript receipt. Existing outputs are protected.`;

async function ensureUnused(paths) {
  for (const path of paths) {
    try { await stat(path); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    throw new Error(`Choose a new output path. ${path} already exists.`);
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || ['help', '--help', '-h'].includes(command)) { console.log(usage); return; }
  if (command === 'status' || command === 'voices') {
    if (args.length) throw new Error(`${command} takes no arguments.`);
    const result = await (command === 'status' ? probeCodex : listVoices)({ signal: abort.signal });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command !== 'record') throw new Error(`Unknown command.\n${usage}`);
  const { values } = parseArgs({ args, options: {
    file: { type: 'string' }, out: { type: 'string' }, text: { type: 'string' }, voice: { type: 'string' },
  } });
  if (Boolean(values.file) === Boolean(values.text) || !values.out || !/\.wav$/i.test(values.out)) {
    throw new Error('Provide one of --file or --text and a --out path ending in .wav.');
  }
  const path = resolve(values.out);
  const receiptPath = `${path}.json`;
  const paths = [path, receiptPath];
  await ensureUnused(paths);
  if (values.file && (await stat(values.file)).size > MAX_TEXT_CHARACTERS * 4 + 3) throw new Error('The script file is too large.');
  const text = cleanText(values.file ? (await readFile(values.file, 'utf8')).replace(/^\uFEFF/u, '') : values.text);
  const voice = normalizeVoice(values.voice);
  const recorded = await recordNarration(text, { voice, signal: abort.signal, onProgress(progress) {
    process.stderr.write(`${JSON.stringify(progress)}\n`);
  } });
  const receipt = { file: path, service: 'Codex CLI / ChatGPT Voice', voice: recorded.voice, segments: recorded.segments,
    sampleRate: recorded.sampleRate, durationSeconds: recorded.durationSeconds, transcript: recorded.transcript,
    sha256: createHash('sha256').update(recorded.wav).digest('hex') };
  const outputs = [];
  try {
    await writeFile(path, recorded.wav, { flag: 'wx', flush: true }); outputs.push(path);
    await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx', flush: true }); outputs.push(receiptPath);
  } catch (error) {
    await Promise.allSettled(outputs.map((output) => rm(output, { force: true })));
    throw error;
  }
  console.log(JSON.stringify({ ...receipt, receipt: receiptPath }, null, 2));
}

try { await main(); }
catch (error) {
  console.error(error.message);
  process.exitCode = abort.signal.aborted ? 130 : 1;
}

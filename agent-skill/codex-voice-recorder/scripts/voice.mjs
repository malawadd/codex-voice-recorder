import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const skill = fileURLToPath(new URL('../', import.meta.url));
const exists = (path) => access(path).then(() => true, () => false);
const config = await readFile(join(skill, 'companion.json'), 'utf8')
  .then((value) => JSON.parse(value.replace(/^\uFEFF/u, '')), () => ({}));
const candidates = [process.env.CODEX_VOICE_RECORDER_HOME, config.appDirectory, resolve(skill, '..', '..')];
let app;
for (const candidate of candidates.filter(Boolean)) {
  const manifest = await readFile(join(candidate, 'package.json'), 'utf8')
    .then((value) => JSON.parse(value), () => ({}));
  if (manifest.name === 'codex-voice-recorder' && await exists(join(candidate, 'cli.mjs'))) {
    app = resolve(candidate);
    break;
  }
}
if (!app) {
  console.error('The companion app could not be located. Set CODEX_VOICE_RECORDER_HOME or rerun Install Agent Skill.ps1 from the app folder.');
  process.exitCode = 1;
} else {
  const bundledNode = join(app, '.runtime', 'node.exe');
  const node = await exists(bundledNode) ? bundledNode : process.execPath;
  const child = spawn(node, [join(app, 'cli.mjs'), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });
  const stop = () => { if (process.platform !== 'win32') child.kill('SIGINT'); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  child.on('error', (error) => {
    console.error(`Could not start the recorder. ${error.message}`);
    process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
  });
}

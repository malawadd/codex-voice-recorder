# Codex Voice Recorder

Record scripts with the Realtime voices available to your signed-in Codex CLI. Paste text, pick a voice from the live catalog, and play or save a single WAV. The app runs on your computer and uses your existing ChatGPT login.

## Install the Codex skill on Windows

You’ll need Git, PowerShell, Node.js 24 or later, and Codex signed in with ChatGPT. Audio generation requires internet access and a Codex build that supports Realtime v3. [Codex app-server documentation](https://learn.chatgpt.com/docs/app-server#experimental-api-opt-in)

```powershell
git clone https://github.com/malawadd/codex-voice-recorder.git
Set-Location codex-voice-recorder
npm ci
npx playwright install --only-shell chromium
& '.\Install Agent Skill.ps1'
node cli.mjs status
node cli.mjs voices
```

`status` shows the detected CLI version, login type, and browser availability. If you need to sign in, run `codex login` and choose **Sign in with ChatGPT**, or sign in through the Codex desktop app. `voices` checks which presets your CLI offers. The installer registers the [skill](agent-skill/codex-voice-recorder/SKILL.md) in your local Codex skills directory. Keep the clone in place or rerun the installer after moving it.

Open a new Codex session and try this prompt with your script.

> Use $codex-voice-recorder to record the text below in Juniper and save it as intro.wav.

## Use the browser studio

From the source folder, run these commands after installing the dependencies.

```powershell
npm run build
npm start
```

Paste up to 24,000 characters, select a voice, and click **Generate audio**. You can listen to the result, inspect its transcript, and download the WAV. Keep the terminal open while recording. Press Ctrl+C when you’ve finished.

## Use the recorder from a terminal

Save your script as a UTF-8 text file. The following command writes a WAV and a JSON receipt with the transcript, voice, sample rate, duration, and checksum.

```powershell
node cli.mjs record --file '.\script.txt' --out '.\intro.wav' --voice juniper
```

Use a new WAV path for each take. Omit `--voice` to let Codex pick its default. The recorder splits long scripts into ordered chunks, checks the transcript, and joins the audio. It retries or splits a chunk if Codex changes the reading and identifies the segment if the mismatch persists.

## Build a portable Windows folder

With the matching Playwright Chromium installed and the studio built, run this from the source folder using a Windows x64 Node installation with its license file.

```powershell
& '.\scripts\Package-Windows.ps1'
```

The script creates `voice-recorder-portable` next to the source folder. Keep that folder together and open `Launch Voice Recorder.cmd`. It includes Node and Chromium for recording and uses your default browser for the studio. Run `Install Agent Skill.ps1` from the portable folder if you want to register its copy of the skill. `Voice Recorder CLI.cmd` accepts the same arguments as `node cli.mjs`.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The recorder can’t find Codex | It checks `PATH`, common Windows npm and WinGet locations, app aliases, and the installed Codex desktop app. If Codex lives elsewhere, set `CODEX_VOICE_CLI` to the full executable path and restart the recorder. |
| No Realtime voice catalog | Run `node cli.mjs voices` to check support. In the studio, click **Refresh** after changing the CLI or signing in. |
| Chromium is unavailable | From a source checkout, run `npx playwright install --only-shell chromium`. To point at an existing Chromium executable, set `CODEX_VOICE_BROWSER` to its full path. |
| A voice fails to connect | Retry that preset or pick another voice from the live list. |
| Codex can’t find the skill | Run `Install Agent Skill.ps1` from your current recorder folder and start a new Codex session. |

## Data and output

The studio runs locally. Scripts are sent to Codex Realtime when you generate audio. Download the WAV to keep it. The studio removes temporary previews on normal shutdown. A forced termination can leave temporary WAVs behind. ChatGPT Voice output is for personal, noncommercial use and is subject to limits on distributing standalone audio. [OpenAI Voice terms](https://openai.com/policies/service-terms/#8-voice-conversations)

Run `npm run check` and `npm test` to check the source and the recorder’s automated tests.

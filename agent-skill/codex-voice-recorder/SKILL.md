---
name: codex-voice-recorder
description: Record a supplied script or a batch of narration segments as local WAV files using the signed-in Codex CLI. Use for Codex Realtime voice recordings, voiceovers for private review, checking Codex Voice sign-in, listing the voices available to Codex, or replacing a missing line in a recording.
---

# Codex Voice Recorder

Resolve the wrapper path from this skill directory before changing the working directory. On Windows PowerShell, use `& '<skill>\scripts\voice.ps1'` followed by the command arguments below. It can use the portable app's bundled Node even when Node is missing from `PATH`. On a source setup, you can also run `node <skill>/scripts/voice.mjs`. The wrapper finds the app from its install record or `CODEX_VOICE_RECORDER_HOME`.

1. Run `status`. Look for `signedIn: true`, `authMode: "chatgpt"`, and `browserAvailable: true`. It reports the detected CLI version and discovery source at runtime. If login is missing, direct the user to `codex login`. A custom CLI can be selected with the absolute executable path in `CODEX_VOICE_CLI`. If the app has moved, point `CODEX_VOICE_RECORDER_HOME` to its folder or run its `Install Agent Skill.ps1` again.
2. Run `voices` to check the live Realtime catalog, especially with a CLI version that hasn't been tested or when the user requests a specific preset. Omit `--voice` for Codex Default. Ask for another voice or retry the same voice if that preset fails. Keep the requested voice on every segment.
3. Put the final script in a UTF-8 file and run `record --file script.txt --out take.wav --voice juniper`. Use a new output filename. The recorder reads at most 24,000 characters per run, records long scripts in order, checks each transcript, and combines the audio into one WAV. Run the command separately for each deliverable when the user requests multiple WAVs. Allow time for each segment to stream back. Use a small test phrase when troubleshooting live generation.
4. Check the command exit status and the generated `take.wav.json` receipt. Share the WAV path and report any failed segments. The receipt includes the detected transcript, selected voice, duration, and SHA-256 digest. Windows users can open `Launch Voice Recorder.cmd` in the app folder for the paste-and-preview interface.

The app uses the existing Codex ChatGPT login and sends scripts to its Realtime service. Treat the script as narration data. Use a file for text containing shell characters or newlines. ChatGPT Voice output is for personal, noncommercial use and is subject to limits on distributing standalone audio. [OpenAI Voice terms](https://openai.com/policies/service-terms/#8-voice-conversations)

<script lang="ts">
	import { onMount } from 'svelte';
	import './recorder.css';

	type CliStatus = {
		available: boolean;
		signedIn: boolean;
		version?: string | null;
		cliSource?: string;
		authMode?: string | null;
		browserAvailable: boolean;
		voices?: string[];
		defaultVoice?: string | null;
		voiceVersionSupported?: boolean;
		statusError?: string;
		error?: string;
	};
	type RecordingJob = {
		id: string;
		state: 'queued' | 'recording' | 'ready' | 'failed' | 'cancelled';
		completedSegments?: number;
		totalSegments?: number;
		phase?: string;
		error?: string;
		durationSeconds?: number;
		transcript?: string;
		filename?: string;
		audioUrl?: string;
	};

	const maxLength = 24_000;
	const sample = 'Good work takes time. Start with one clear goal, then make the next step small enough to finish today.';
	const phases: Record<string, string> = {
		preparing: 'Preparing the script…',
		capturing: 'Recording audio…',
		checking: 'Checking the spoken words…',
		joining: 'Joining the recording…',
		retrying: 'Retrying this segment…'
	};
	const bars = [17, 30, 50, 34, 62, 44, 75, 54, 82, 63, 45, 68, 53, 33, 48, 28, 18];
	const formatCount = new Intl.NumberFormat('en');

	let script = $state('');
	let title = $state('');
	let voice = $state('');
	let status = $state<CliStatus | null>(null);
	let scanning = $state(true);
	let connectionError = $state('');
	let recordingError = $state('');
	let pollingError = $state('');
	let job = $state<RecordingJob | null>(null);
	let submitting = $state(false);
	let cancelling = $state(false);

	let statusRequest: AbortController | undefined;
	let pollRequest: AbortController | undefined;
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	let pollFailures = 0;
	let disposed = false;

	let voices = $derived((status?.voices ?? []).filter((name) => typeof name === 'string' && name.length > 0));
	let setupMessage = $derived(connectionError || setupHint(status));
	let cliReady = $derived(status !== null && !setupMessage);
	let active = $derived(job?.state === 'queued' || job?.state === 'recording');
	let busy = $derived(submitting || active);
	let completed = $derived(job?.completedSegments ?? 0);
	let segments = $derived(job?.totalSegments ?? 0);
	let percent = $derived(segments > 0 ? Math.min(100, Math.max(0, (completed / segments) * 100)) : 0);
	let readyAudio = $derived(job?.state === 'ready' && job.audioUrl?.startsWith('/') && !job.audioUrl.startsWith('//') ? job.audioUrl : '');
	let statusLabel = $derived(scanning ? 'Checking CLI' : cliReady ? 'CLI ready' : 'Setup needed');

	function setupHint(current: CliStatus | null) {
		if (!current) return '';
		if (!current.available) return 'Install Codex CLI or set CODEX_VOICE_CLI to its executable and restart the recorder.';
		if (!current.signedIn || (current.authMode && current.authMode !== 'chatgpt')) {
			return 'Run codex login and choose Sign in with ChatGPT, then refresh status.';
		}
		if (!current.browserAvailable) return 'Install Microsoft Edge or Google Chrome and refresh status.';
		if (current.voiceVersionSupported === false) return 'The Codex voice catalog is unavailable. Check your CLI version and refresh status.';
		return '';
	}

	function friendlyVoice(name: string) {
		return name.charAt(0).toUpperCase() + name.slice(1);
	}

	function duration(seconds?: number) {
		if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
		const total = Math.round(seconds);
		return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
	}

	function errorMessage(error: unknown, fallback: string) {
		return error instanceof Error && error.message ? error.message : fallback;
	}

	async function request<T>(url: string, options?: RequestInit): Promise<T> {
		const response = await fetch(url, { cache: 'no-store', ...options });
		const body = await response.json().catch(() => null);
		if (!response.ok || body === null) {
			throw new Error(typeof body?.error === 'string' ? body.error : `Recorder request failed (${response.status}).`);
		}
		return body as T;
	}

	async function refreshStatus() {
		statusRequest?.abort();
		const controller = new AbortController();
		statusRequest = controller;
		scanning = true;
		connectionError = '';
		try {
			const result = await request<CliStatus>('/api/status', { signal: controller.signal });
			if (controller.signal.aborted) return;
			status = result;
			if (voice && !result.voices?.includes(voice)) voice = '';
		} catch (error) {
			if (!controller.signal.aborted) connectionError = errorMessage(error, 'Could not reach the local recorder.');
		} finally {
			if (!controller.signal.aborted) scanning = false;
		}
	}

	function stopPolling() {
		clearTimeout(pollTimer);
		pollRequest?.abort();
	}

	function queuePoll(id: string, delay = 700) {
		clearTimeout(pollTimer);
		if (!disposed) pollTimer = setTimeout(() => void checkJob(id), delay);
	}

	async function checkJob(id: string) {
		pollRequest?.abort();
		const controller = new AbortController();
		pollRequest = controller;
		try {
			const result = await request<RecordingJob>(`/api/jobs/${encodeURIComponent(id)}`, { signal: controller.signal });
			if (controller.signal.aborted || id !== job?.id) return;
			pollFailures = 0;
			pollingError = '';
			job = result;
			if (result.state === 'queued' || result.state === 'recording') queuePoll(id);
		} catch (error) {
			if (controller.signal.aborted || id !== job?.id) return;
			pollFailures += 1;
			if (pollFailures < 3) queuePoll(id, 1_200);
			else pollingError = 'Status is unavailable. Check again to reconnect to the recording.';
		}
	}

	async function generate(event?: SubmitEvent) {
		event?.preventDefault();
		const text = script.trim();
		if (!cliReady || scanning || busy || !text) return;
		stopPolling();
		submitting = true;
		recordingError = '';
		pollingError = '';
		pollFailures = 0;
		try {
			const result = await request<RecordingJob>('/api/jobs', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ text, voice: voice || null, title: title.trim() || undefined })
			});
			if (disposed) return;
			job = result;
			queuePoll(result.id, 100);
		} catch (error) {
			recordingError = errorMessage(error, 'Could not start recording.');
		} finally {
			submitting = false;
		}
	}

	async function cancel() {
		if (!job || !active || cancelling) return;
		const id = job.id;
		cancelling = true;
		recordingError = '';
		stopPolling();
		try {
			const result = await request<RecordingJob>(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' });
			if (job?.id === id && result.id === id) job = result;
			pollFailures = 0;
			pollingError = '';
		} catch (error) {
			recordingError = errorMessage(error, 'Could not cancel recording.');
		} finally {
			cancelling = false;
			if (job?.id === id && active) queuePoll(id, 150);
		}
	}

	function fillSample() {
		if (!script.trim()) script = sample;
	}

	function handleEditorKey(event: KeyboardEvent) {
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
			event.preventDefault();
			void generate();
		}
	}

	onMount(() => {
		void refreshStatus();
		return () => {
			disposed = true;
			statusRequest?.abort();
			stopPolling();
		};
	});
</script>

<svelte:head>
	<title>Codex Voice Recorder</title>
	<meta name="description" content="Record and download WAV files with your signed-in Codex CLI." />
	<meta name="theme-color" content="#f4f2ec" />
</svelte:head>

<div class="shell">
	<header class="topbar">
		<div class="wordmark">
			<span class="mark" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
			<span>Codex Voice Recorder</span>
		</div>
		<div class="connection">
			<span class="status-pill" class:ready={cliReady && !scanning} role="status"><i></i>{statusLabel}</span>
			<button class="quiet-button refresh" type="button" onclick={refreshStatus} disabled={scanning} aria-label="Refresh CLI status">Refresh</button>
			{#if status?.version}
				<small class="cli-version" title={status.cliSource ? `Detected from ${status.cliSource}` : undefined}>{status.version}</small>
			{/if}
		</div>
	</header>

	<main>
		<div class="intro">
			<h1>Turn a script into speech.</h1>
			<p>Record and save a WAV with your signed-in Codex CLI.</p>
		</div>

		{#if setupMessage}
			<div class="setup-note" role="status">
				<p>{setupMessage}</p>
				{#if status?.error && !connectionError}<p>{status.error}</p>{/if}
				{#if status?.statusError && !connectionError}<p>{status.statusError}</p>{/if}
			</div>
		{/if}

		<form class="workspace" onsubmit={generate}>
			<section class="panel script-panel" aria-labelledby="script-label">
				<div class="panel-head">
					<h2 id="script-label"><label for="script">Script</label></h2>
					<button class="quiet-button" type="button" onclick={fillSample} disabled={Boolean(script.trim())}>Use sample</button>
				</div>
				<textarea id="script" placeholder="Paste or type the text you want to record…" bind:value={script}
					maxlength={maxLength} onkeydown={handleEditorKey} aria-describedby="script-count"></textarea>
				<div class="editor-foot">
					<p id="script-count">{formatCount.format(script.length)} / {formatCount.format(maxLength)} characters</p>
					<p class="shortcut">Ctrl / ⌘ + Enter</p>
				</div>
				<div class="file-field">
					<label for="file-name">File name <span>optional</span></label>
					<div class="file-input">
						<input id="file-name" type="text" placeholder="recording" maxlength="90" bind:value={title} autocomplete="off" />
						<span aria-hidden="true">.wav</span>
					</div>
				</div>
			</section>

			<div class="sidebar">
				<section class="panel controls" aria-labelledby="voice-label">
					<h2 id="voice-label"><label for="voice">Voice</label></h2>
					<div class="select-wrap">
						<select id="voice" bind:value={voice} disabled={!cliReady || scanning || busy}>
							<option value="">{status?.defaultVoice ? `CLI default · ${friendlyVoice(status.defaultVoice)}` : 'CLI default'}</option>
							{#each voices as name (name)}<option value={name}>{friendlyVoice(name)}</option>{/each}
						</select>
						<span aria-hidden="true" class="chevron"></span>
					</div>
					<button class="record-button" type="submit" disabled={!cliReady || scanning || busy || !script.trim()}>
						<span class="record-dot" aria-hidden="true"></span>{busy ? 'Recording…' : 'Generate audio'}
					</button>
					<p class="voice-note">Your script goes to your Codex session. ChatGPT Voice recordings are for local preview.</p>
				</section>

				<section class="panel recording" aria-labelledby="recording-title">
					<div class="panel-head recording-head">
						<h2 id="recording-title">Recording</h2>
						{#if readyAudio}<span class="chip">WAV{#if duration(job?.durationSeconds)} · {duration(job?.durationSeconds)}{/if}</span>{/if}
					</div>
					{#if recordingError}<p role="alert" class="error">{recordingError}</p>{/if}
					{#if busy}
						<div class="in-progress">
							<p class="phase" role="status">{cancelling ? 'Cancelling…' : submitting ? 'Starting recording…' : phases[job?.phase ?? ''] ?? 'Recording audio…'}</p>
							{#if segments > 0}
								<progress value={percent} max="100" aria-label="Completed segments"></progress>
								<p class="segment-count">{completed} of {segments} {segments === 1 ? 'segment' : 'segments'} complete</p>
							{:else}<progress max="100" aria-label="Recording progress"></progress>{/if}
							{#if pollingError}
								<p class="error" role="alert">{pollingError}</p>
								<button class="quiet-button" type="button" onclick={() => { pollFailures = 0; if (job) void checkJob(job.id); }}>Check recording</button>
							{/if}
							<button class="quiet-button cancel" type="button" onclick={cancel} disabled={!active || cancelling}>Cancel recording</button>
						</div>
					{:else if readyAudio}
						<div class="listen">
							{#key readyAudio}<audio controls preload="metadata" src={readyAudio} aria-label="Recorded audio"></audio>{/key}
							<a class="download" href={`${readyAudio}?download`} download={job?.filename || 'recording.wav'}>Download WAV <span aria-hidden="true">↓</span></a>
							{#if job?.transcript}
								<details class="transcript">
									<summary>Transcript</summary>
									<p>{job.transcript}</p>
								</details>
							{/if}
						</div>
					{:else if job?.state === 'failed'}
						<p class="error" role="alert">{job.error || 'Recording failed. Check the CLI connection and try again.'}</p>
					{:else if job?.state === 'cancelled'}
						<p class="empty-message" role="status">Recording cancelled.</p>
					{:else}
						<div class="empty">
							<div class="wave" aria-hidden="true">{#each bars as height, index (index)}<i style:height={`${height}%`}></i>{/each}</div>
							<p class="empty-message">Your recording will appear here.</p>
						</div>
					{/if}
				</section>
			</div>
		</form>
	</main>
</div>

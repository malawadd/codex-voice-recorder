// This function runs in the browser; no machine audio inputs are exposed.
export async function prepareVoicePeer() {
  const connection = new RTCPeerConnection({ iceServers: [] });
  const events = connection.createDataChannel('oai-events');
  const session = { connection, events, ready: false, transcript: '', active: false, blocks: [], lastSpeech: 0 };
  window.codexVoice = session;

  events.onmessage = ({ data }) => {
    let message;
    try { message = JSON.parse(data); } catch { return; }
    const type = message.type;
    if (type === 'session.started' || type === 'session.created') session.ready = true;
    if (!session.active) return;
    if (type === 'response.audio_transcript.done' || type === 'response.output_audio_transcript.done') {
      session.transcript = typeof message.transcript === 'string' ? message.transcript.trim() : '';
    }
  };

  const silent = new AudioContext();
  const input = silent.createMediaStreamDestination();
  const oscillator = silent.createOscillator();
  const mute = silent.createGain();
  mute.gain.value = 0;
  oscillator.connect(mute).connect(input);
  oscillator.start();
  connection.addTrack(input.stream.getAudioTracks()[0], input.stream);

  connection.ontrack = ({ track }) => {
    if (track.kind !== 'audio') return;
    const stream = new MediaStream([track]);
    const player = document.createElement('audio');
    player.autoplay = true;
    player.muted = true;
    player.srcObject = stream;
    document.body.append(player);
    void player.play().catch(() => {});

    const incoming = new AudioContext({ sampleRate: 24000 });
    session.incoming = incoming;
    void incoming.resume().catch(() => {});
    const source = incoming.createMediaStreamSource(stream);
    const capture = incoming.createScriptProcessor(2048, 1, 1);
    const silence = incoming.createGain();
    silence.gain.value = 0;
    source.connect(capture).connect(silence).connect(incoming.destination);
    capture.onaudioprocess = ({ inputBuffer }) => {
      if (!session.active) return;
      const samples = inputBuffer.getChannelData(0);
      const pcm = new Int16Array(samples.length);
      let peak = 0;
      for (let index = 0; index < samples.length; index++) {
        peak = Math.max(peak, Math.abs(samples[index]));
        pcm[index] = Math.round(Math.max(-1, Math.min(1, samples[index])) * 32767);
      }
      if (peak > 0.008) session.lastSpeech = performance.now();
      session.blocks.push(pcm);
    };
  };

  await connection.setLocalDescription(await connection.createOffer());
  if (connection.iceGatheringState !== 'complete') {
    await Promise.race([
      new Promise(resolve => {
        connection.addEventListener('icegatheringstatechange', () => {
          if (connection.iceGatheringState === 'complete') resolve();
        });
      }),
      new Promise(resolve => setTimeout(resolve, 1000)),
    ]);
  }
  return connection.localDescription.sdp;
}

export function collectVoicePcm() {
  const session = window.codexVoice;
  session.active = false;
  const pcm = new Int16Array(session.blocks.reduce((total, block) => total + block.length, 0));
  let offset = 0;
  for (const block of session.blocks) {
    pcm.set(block, offset);
    offset += block.length;
  }
  const bytes = new Uint8Array(pcm.buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { sampleRate: session.incoming?.sampleRate, data: btoa(binary) };
}

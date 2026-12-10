// Audio capture for a real meeting on the live screen: the mic is the seller, the shared call audio is the client.
// "Mic + call" sends both at once on one socket, each on its own channel, so the transcript hears both sides.
// It opens a session on the meeting's board, records the consent the seller confirmed, and streams 16 kHz frames over the live socket.
// A phone drops the connection, locks its screen or lends its microphone to a call. Capture goes on: audio waits in a bounded buffer
// (web/capture-outbox.js), the socket is reopened on the SAME session with backoff (web/reconnect.js), the buffer is sent in order and
// the server drops repeats by sequence number. The screen is kept awake while recording (web/wake-lock.js). What could not be captured
// is reported as a gap, never hidden. A web page cannot record while Safari is in the background or the phone is locked: that is the limit.
// Owners can also replay a recording of their own at normal speed, as if it were live (this was the station's "Replay a recording").
// Browser only. The caller owns the consent dialog and shows errors.
import { clockText, createOutbox, durationText } from "/capture-outbox.js";
import { statusOf } from "/capture-status.js";
import { createReconnector, GIVE_UP_MS, isPermanentClose } from "/reconnect.js";
import { createWakeLock } from "/wake-lock.js";

const FRAME_RATE = 16000;
/** The server acknowledges every few chunks. No acknowledgement for this long while sending means the link is dead without saying so. */
const ACK_TIMEOUT_MS = 15000;
const RESUME_WAIT_MS = 2000;
const SEND_BACKLOG_BYTES = 2_000_000;
const CHANNEL_NAME = { 0: "mic", 1: "tab", 2: "mixed" };

function frame(channelByte, pcm16) {
  const out = new Uint8Array(1 + pcm16.byteLength);
  out[0] = channelByte;
  out.set(new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength), 1);
  return out;
}

const wsUrl = (sessionId) => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live?session=${sessionId}`;

/**
 * @param {{ api: Function, boardId: string, onState: (running: boolean, kind: string) => void, onError: (message: string) => void,
 *   onStatus?: (s: object) => void, onGap?: (g: { startMs: number, endMs: number, reason: string }) => void,
 *   onGiveUp?: (info: { capturedMs: number, unsentMs: number, why: string }) => void, t?: (key: string, vars?: object) => string }} o
 */
export function createCapture({ api, boardId, onState, onError, onStatus, onGap, onGiveUp, t = (key) => key }) {
  const cap = {
    ws: null, adopted: null, session: null, streams: [], ctx: null, pipes: {}, running: false, kind: "", stopping: false,
    t0: 0, outbox: null, linkDown: false, retryAt: null, micPaused: false, micDead: false, hiddenAt: 0,
    lastAckAt: 0, sentSinceAck: false, timers: [], listeners: [], reconnector: null, wake: null, wakeHeld: false, fatal: false,
  };

  const now = () => performance.now() - cap.t0;
  const emit = () => {
    if (!onStatus) return;
    const s = statusOf({ running: cap.running, linkDown: cap.linkDown, retryAtMs: cap.retryAt, nowMs: Date.now(), micPaused: cap.micPaused });
    onStatus({ ...s, micDead: cap.micDead, wakeSupported: cap.wake?.supported ?? false, wakeHeld: cap.wakeHeld, hidden: document.visibilityState === "hidden" });
  };

  // ---------- socket ----------

  /** Old-style one-shot socket, for the owner's replay: no resume, nothing is buffered. */
  async function openPlainSocket(kind) {
    const session = await api(`/api/boards/${boardId}/sessions`, { method: "POST", body: { kind } });
    await api(`/api/sessions/${session.id}/consent`, { method: "POST", body: { checkbox: true } });
    const ws = new WebSocket(wsUrl(session.id));
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data);
        if (m.type === "error") onError(m.message);
      } catch {
        /* a frame that is not JSON is ignored */
      }
    };
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error("The live connection failed. Try again."));
    });
    cap.ws = ws;
    return ws;
  }

  function sendFrame(bytes) {
    const ws = cap.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !cap.adopted) return false;
    if (ws.bufferedAmount > SEND_BACKLOG_BYTES) return false;
    ws.send(bytes);
    if (!cap.sentSinceAck) cap.lastAckAt = Date.now();
    cap.sentSinceAck = true;
    return true;
  }
  const sendGap = (g) => {
    const ws = cap.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !cap.adopted) return false;
    ws.send(JSON.stringify({ type: "gap", start_ms: g.startMs, end_ms: g.endMs, reason: g.reason }));
    return true;
  };
  const pump = () => cap.outbox?.flush(sendFrame, sendGap);

  function onMessage(ws, e, adopt) {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (m.type === "resumed") adopt(m.acked || {});
    else if (m.type === "ack") {
      cap.outbox?.ack(m.channel, m.seq);
      cap.lastAckAt = Date.now();
      cap.sentSinceAck = false;
    } else if (m.type === "gap_ack") cap.outbox?.ackGap(m.start_ms, m.end_ms);
    else if (m.type === "error") onError(m.message);
  }

  /**
   * Opens the live socket on the session. Resolves true once the server has said which chunks it already holds; whatever is left in
   * the buffer is then sent in order. Resolves false when the socket did not open (the retry loop tries again).
   */
  function connect() {
    return new Promise((resolve) => {
      let settled = false;
      let ws;
      const done = (ok) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };
      try {
        ws = new WebSocket(wsUrl(cap.session.id));
      } catch {
        return done(false);
      }
      const adopt = (acked) => {
        if (ws.readyState !== WebSocket.OPEN || (settled && cap.ws === ws)) return;
        cap.ws = ws;
        cap.adopted = ws;
        cap.linkDown = false;
        cap.retryAt = null;
        cap.lastAckAt = Date.now();
        cap.sentSinceAck = false;
        cap.outbox.rewind();
        cap.outbox.ackAll(acked);
        done(true);
        pump();
        emit();
      };
      ws.onopen = () => setTimeout(() => adopt({}), RESUME_WAIT_MS);
      ws.onmessage = (e) => onMessage(ws, e, adopt);
      ws.onerror = () => {};
      ws.onclose = (e) => {
        done(false);
        // The server says "do not come back" on the first message of an attempt too (signed out, meeting ended, window over).
        if (isPermanentClose(e.code) && !cap.stopping) return permanentClose(e.code);
        socketClosed(ws);
      };
    });
  }

  /** A close code that means the session cannot be resumed: keep what was captured and say why. */
  function permanentClose(code) {
    fatal(code === 4409 ? t("ended") : code === 4401 ? t("signedOut") : t("windowOver"));
  }

  /** An adopted socket closed. A planned stop is quiet; anything else is a drop to ride out. */
  function socketClosed(ws) {
    if (cap.stopping || cap.ws !== ws) return;
    if (cap.adopted === ws) cap.adopted = null;
    drop();
  }

  function drop() {
    if (!cap.running || cap.stopping || cap.fatal) return;
    cap.linkDown = true;
    cap.adopted = null;
    try {
      cap.ws?.close();
    } catch {
      /* already closed */
    }
    cap.reconnector.down();
    emit();
  }

  /** Reconnecting failed for good, or the server will not take the session back: keep what was captured, stop the microphone, tell the page. */
  function fatal(why) {
    if (cap.fatal) return;
    cap.fatal = true;
    const capturedMs = Math.round(now());
    cap.outbox?.finish(now());
    for (const g of cap.outbox?.takeEvents() ?? []) onGap?.(g);
    const unsentMs = cap.outbox?.unsentMs() ?? 0;
    teardown();
    onGiveUp?.({ capturedMs, unsentMs, why });
  }

  // ---------- the microphone ----------

  /** One source's audio as 16 kHz frames tagged with its channel (0 = mic, the seller; 1 = call, the client; 2 = one recorder for everyone). */
  function pipe(ctx, stream, channelByte) {
    const source = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    source.connect(proc);
    proc.connect(ctx.destination); // the processor writes nothing, so this plays silence
    const ratio = ctx.sampleRate / FRAME_RATE;
    const channel = CHANNEL_NAME[channelByte];
    proc.onaudioprocess = (e) => {
      const input = e.inputBuffer.getChannelData(0);
      const n = Math.floor(input.length / ratio);
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i += 1) pcm[i] = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] || 0)) * 0x7fff;
      cap.outbox.push(channel, new Uint8Array(pcm.buffer), now());
      for (const g of cap.outbox.takeEvents()) onGap?.(g);
      pump();
    };
    cap.pipes[channelByte] = { source, proc, stream };
    const track = stream.getAudioTracks()[0];
    // A call, Siri or another app takes the microphone: the track mutes or ends. The phone is the one pausing us; say so.
    if (channelByte !== 1 && track) {
      track.onmute = () => micLost("mic");
      track.onunmute = () => micBack();
      track.onended = () => {
        micLost("mic");
        void recoverMic();
      };
    }
  }

  function unpipe(channelByte) {
    const p = cap.pipes[channelByte];
    if (!p) return;
    try {
      p.proc.onaudioprocess = null;
      p.source.disconnect();
      p.proc.disconnect();
    } catch {
      /* already disconnected */
    }
    delete cap.pipes[channelByte];
  }

  /** Every microphone track is live and not muted. The call's own track (channel 1) is not the phone's to take. */
  const micOk = () => Object.entries(cap.pipes).every(([key, p]) => Number(key) === 1 || p.stream.getAudioTracks().every((x) => x.readyState === "live" && !x.muted));

  function micLost(reason) {
    // A locked screen mutes the microphone too: the cause is the lock, not "another app".
    cap.outbox?.setReason(document.visibilityState === "hidden" ? "hidden" : reason);
    cap.micPaused = true;
    emit();
  }
  function micBack() {
    if (!micOk()) return;
    cap.micPaused = false;
    cap.micDead = false;
    emit();
  }

  const micConstraints = (alone) => (alone ? { echoCancellation: false, noiseSuppression: false, autoGainControl: true } : { echoCancellation: true, noiseSuppression: true, autoGainControl: true });

  /**
   * The microphone track ended (a call, Siri, another app). Ask for the microphone again. Safari often only allows it from a tap, so a
   * refusal is not an error to hide: the status says the microphone could not come back and offers Resume microphone.
   */
  async function recoverMic() {
    if (!cap.running || cap.stopping) return false;
    const channelByte = cap.pipes[0] ? 0 : cap.pipes[2] ? 2 : -1;
    if (channelByte < 0) return false;
    try {
      if (cap.ctx.state !== "running") await cap.ctx.resume();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(!cap.pipes[1]) });
      const old = cap.pipes[channelByte];
      old?.stream.getTracks().forEach((x) => x.stop());
      cap.streams = cap.streams.filter((s) => s !== old?.stream);
      unpipe(channelByte);
      cap.streams.push(stream);
      pipe(cap.ctx, stream, channelByte);
      micBack();
      return true;
    } catch {
      cap.micDead = true;
      cap.micPaused = true;
      emit();
      return false;
    }
  }

  // ---------- page and network events ----------

  function listen(target, type, fn) {
    target.addEventListener(type, fn);
    cap.listeners.push(() => target.removeEventListener(type, fn));
  }

  function watchPage() {
    listen(document, "visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        // Phones stop the microphone now. Whatever the clock shows missing after this is called "the screen was locked".
        cap.hiddenAt = Date.now();
        cap.outbox?.setReason("hidden");
      } else {
        resumePage();
        // If nothing was lost, "hidden" must not label some later gap.
        setTimeout(() => document.visibilityState === "visible" && cap.outbox?.setReason("phone"), 5000);
      }
      emit();
    });
    listen(window, "pagehide", () => cap.outbox?.setReason("hidden"));
    listen(window, "pageshow", () => resumePage());
    listen(window, "online", () => cap.reconnector?.retryNow());
    listen(window, "offline", () => {
      cap.outbox?.setReason("offline");
      drop();
    });
  }

  /** The page is visible again: wake the audio, get the microphone back if the phone took it, reconnect without waiting out the backoff. */
  function resumePage() {
    if (!cap.running || cap.stopping) return;
    if (cap.ctx && cap.ctx.state !== "running") cap.ctx.resume().catch(() => {});
    const tracks = Object.values(cap.pipes).flatMap((p) => p.stream.getAudioTracks());
    if (cap.micPaused || tracks.some((x) => x.readyState === "ended")) void recoverMic();
    if (cap.linkDown) cap.reconnector.retryNow();
    else if (cap.adopted && cap.adopted.readyState !== WebSocket.OPEN) drop();
    emit();
  }

  /** Every 2 s: a link that stays "open" but acknowledges nothing is dead. Every second: redraw the countdown. */
  function startTimers() {
    cap.timers.push(
      setInterval(() => {
        if (cap.adopted && cap.sentSinceAck && Date.now() - cap.lastAckAt > ACK_TIMEOUT_MS) drop();
        for (const g of cap.outbox.takeEvents()) onGap?.(g);
      }, 2000),
      setInterval(emit, 1000),
    );
  }

  // ---------- start and stop ----------

  /** Stop everything local: microphone, audio graph, timers, listeners, the screen lock. The socket is left to the caller. */
  function teardown() {
    cap.running = false;
    cap.reconnector?.stop();
    for (const id of cap.timers) clearInterval(id);
    cap.timers = [];
    for (const off of cap.listeners) off();
    cap.listeners = [];
    for (const s of cap.streams) s.getTracks().forEach((x) => x.stop());
    cap.streams = [];
    for (const key of Object.keys(cap.pipes)) unpipe(Number(key));
    cap.ctx?.close().catch(() => {});
    cap.ctx = null;
    void cap.wake?.stop();
    const last = cap.ws;
    cap.ws = null;
    cap.adopted = null;
    try {
      last?.close();
    } catch {
      /* already closed */
    }
    const was = cap.kind;
    cap.kind = "";
    cap.linkDown = false;
    cap.micPaused = false;
    emit();
    onState(false, was);
  }

  function stop() {
    cap.stopping = true;
    if (cap.outbox && cap.running) {
      cap.outbox.finish(now());
      for (const g of cap.outbox.takeEvents()) onGap?.(g);
      pump();
    }
    const ws = cap.ws;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "stop" }));
    setTimeout(() => {
      try {
        ws?.close();
      } catch {
        /* already closed */
      }
    }, 1500);
    cap.ws = null;
    teardown();
    cap.stopping = false;
    cap.session = null;
    cap.outbox = null;
  }

  const CALL_AUDIO_MISSING =
    'No call audio was shared. Share again: for Teams in a browser pick its tab and turn on "Share tab audio"; for the Teams app pick "Entire screen" and turn on "Share system audio".';

  /** The call's audio: a browser tab, or the whole system for the Teams desktop app. Throws when no audio was shared. */
  async function callStream() {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      // Raw call audio: no voice processing, and the call keeps playing in your headphones.
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
      systemAudio: "include",
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
    });
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((x) => x.stop());
      throw new Error(CALL_AUDIO_MISSING);
    }
    return stream;
  }

  /**
   * With the call shared, the mic is only you: echo cancellation keeps the call's sound out.
   * A mic alone must keep everything it hears, including a client on the laptop speakers, so nothing is cancelled.
   */
  const micStream = (alone) => navigator.mediaDevices.getUserMedia({ audio: micConstraints(alone) });

  /**
   * kind: "both" (mic is you, the call is the client: the normal way), "mic" (one mic for everyone in a room) or "tab" (the call only).
   * The caller has the seller's consent tick before it calls this.
   */
  async function start(kind) {
    if (cap.running) return;
    cap.fatal = false;
    cap.micDead = false;
    cap.micPaused = false;
    try {
      // Ask for the devices first, while the click still counts as the user's gesture.
      const call = kind === "tab" || kind === "both" ? await callStream() : null;
      if (call) cap.streams.push(call);
      const mic = kind === "mic" || kind === "both" ? await micStream(!call) : null;
      if (mic) cap.streams.push(mic);
      // The screen stays on while recording. Where the browser cannot do that, the page shows a hint instead.
      cap.wake = createWakeLock({ onChange: (held) => { cap.wakeHeld = held; emit(); } });
      void cap.wake.start();
      cap.session = await api(`/api/boards/${boardId}/sessions`, { method: "POST", body: { kind: "video" } });
      await api(`/api/sessions/${cap.session.id}/consent`, { method: "POST", body: { checkbox: true } });
      cap.outbox = createOutbox();
      cap.t0 = performance.now();
      cap.reconnector = createReconnector({
        connect,
        giveUpMs: GIVE_UP_MS,
        onWait: (at) => { cap.retryAt = at; emit(); },
        onGiveUp: () => fatal(t("gaveUp")),
      });
      if (!(await connect())) throw new Error("The live connection failed. Try again.");
      const ctx = new AudioContext();
      cap.ctx = ctx;
      ctx.onstatechange = () => {
        if (!cap.running) return;
        // "interrupted" is Safari's word for a call or Siri holding the audio; "suspended" is the page being backgrounded.
        if (ctx.state === "running") micBack();
        else {
          micLost(document.visibilityState === "hidden" ? "hidden" : "mic");
          ctx.resume().catch(() => {});
        }
      };
      // With the call shared, the mic is only you (0). A mic alone hears the whole room (2): the speaker comes from the model.
      if (mic) pipe(ctx, mic, call ? 0 : 2);
      if (call) {
        pipe(ctx, call, 1);
        // Stopping the share from the browser's own bar ends the call audio: say so and stop cleanly.
        call.getAudioTracks()[0].onended = () => {
          if (!cap.running) return;
          onError("Call audio sharing stopped. Start again to keep listening to the client.");
          stop();
        };
      }
      cap.running = true;
      cap.kind = kind;
      watchPage();
      startTimers();
      onState(true, kind);
      emit();
    } catch (error) {
      const denied = error?.name === "NotAllowedError";
      onError(denied ? "Sharing was cancelled or the browser blocked the microphone." : error.message || "Could not start the audio.");
      stop();
    }
  }

  /** The Resume microphone button: a tap is the gesture Safari wants before it hands the microphone back. */
  async function resumeMic() {
    return recoverMic();
  }

  const FRAME = 1365; // samples at 16 kHz, the same frame the browser mic path sends (4096 at 48 kHz)

  /** Play a recording into the board at 1x. opts: { file, from (minutes), len (minutes, 0 = all), hear }. The caller has the seller's consent tick. */
  async function replay({ file, from = 0, len = 0, hear = false }) {
    if (cap.running) return;
    try {
      const bytes = await file.arrayBuffer();
      const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes.slice(0));
      const all = decoded.getChannelData(0);
      const startAt = Math.min(all.length, Math.floor(Math.max(0, from) * 60 * FRAME_RATE));
      const endAt = len ? Math.min(all.length, startAt + Math.floor(len * 60 * FRAME_RATE)) : all.length;
      const ws = await openPlainSocket("replay");
      let audio = null;
      if (hear) {
        audio = new Audio(URL.createObjectURL(file));
        audio.currentTime = Math.max(0, from) * 60;
        audio.play().catch(() => {});
      }
      cap.running = true;
      cap.kind = "replay";
      onState(true, "replay");
      const frameMs = (FRAME / FRAME_RATE) * 1000;
      const t0 = performance.now();
      for (let at = startAt, n = 0; at < endAt && cap.running; at += FRAME, n += 1) {
        const wait = t0 + n * frameMs - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        const slice = all.subarray(at, Math.min(endAt, at + FRAME));
        const pcm = new Int16Array(slice.length);
        for (let i = 0; i < slice.length; i += 1) pcm[i] = Math.max(-1, Math.min(1, slice[i])) * 0x7fff;
        if (ws.readyState !== WebSocket.OPEN) break;
        ws.send(frame(2, pcm)); // 2 = mixed: one recorder for both sides, the speaker comes from the model
      }
      audio?.pause();
      if (cap.running) setTimeout(stop, 4000); // let the last words commit
    } catch (error) {
      onError(error.message || "Could not play the recording.");
      stop();
    }
  }

  return {
    start, stop, replay, resumeMic,
    retryNow: () => cap.reconnector?.retryNow(),
    get running() { return cap.running; },
    get kind() { return cap.kind; },
    /** Seconds of the recording so far, for the "captured" side of a gap note. */
    get elapsedMs() { return cap.running ? Math.round(now()) : 0; },
  };
}

export { clockText, durationText };

// Gapless Web Audio running footsteps player.
// Decodes public/sounds/running.mp3 via import.meta.env.BASE_URL (works on GitHub Pages subpaths),
// trims leading & trailing silence directly from PCM samples, loops gaplessly ONLY while Running.fbx
// is active, fades in/out smoothly, matches playbackRate to run timeScale, and pauses cleanly when
// the manual is open or the tab is hidden.

import { AUDIO } from './config.js';

function trimSilenceBuffer(audioCtx, buffer, threshold) {
  const channels = buffer.numberOfChannels;
  const len = buffer.length;
  let start = 0;
  let end = len - 1;

  const chanData = [];
  for (let c = 0; c < channels; c++) chanData.push(buffer.getChannelData(c));

  // Find first audible sample across all channels
  outerStart:
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < channels; c++) {
      if (Math.abs(chanData[c][i]) > threshold) {
        start = Math.max(0, i - Math.floor(buffer.sampleRate * 0.004));
        break outerStart;
      }
    }
  }

  // Find last audible sample across all channels
  outerEnd:
  for (let i = len - 1; i >= start; i--) {
    for (let c = 0; c < channels; c++) {
      if (Math.abs(chanData[c][i]) > threshold) {
        end = Math.min(len - 1, i + Math.floor(buffer.sampleRate * 0.004));
        break outerEnd;
      }
    }
  }

  const trimmedLen = Math.max(1, end - start + 1);
  const out = audioCtx.createBuffer(channels, trimmedLen, buffer.sampleRate);
  const fadeSamples = Math.min(Math.floor(buffer.sampleRate * 0.004), Math.floor(trimmedLen * 0.25));
  for (let c = 0; c < channels; c++) {
    const src = chanData[c];
    const dst = out.getChannelData(c);
    for (let i = 0; i < trimmedLen; i++) {
      let s = src[start + i];
      if (i < fadeSamples) s *= i / fadeSamples;
      else if (i >= trimmedLen - fadeSamples) s *= (trimmedLen - 1 - i) / fadeSamples;
      dst[i] = s;
    }
  }

  return {
    buffer: out,
    rawDuration: Number(buffer.duration.toFixed(3)),
    trimmedDuration: Number(out.duration.toFixed(3)),
    trimmedStartMs: Math.round((start / buffer.sampleRate) * 1000),
    trimmedEndMs: Math.round(((len - 1 - end) / buffer.sampleRate) * 1000)
  };
}

export function createRunSound() {
  const basePath = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL)
    ? import.meta.env.BASE_URL
    : '/';
  const url = `${basePath.endsWith('/') ? basePath : `${basePath}/`}sounds/running.mp3`;

  let ctx = null;
  let gainNode = null;
  let source = null;
  let trimmedBuffer = null;
  let loadPromise = null;
  let stopTimer = null;

  let enabled = false;
  let paused = false;
  let playing = false;
  let fadingOut = false;
  let currentRate = AUDIO.baseRate;
  let currentGainTarget = 0;
  let stats = { loaded: false, rawDuration: 0, trimmedDuration: 0, trimmedStartMs: 0, trimmedEndMs: 0, error: null };

  function ensureContext() {
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        stats.error = 'Web Audio API unavailable';
        return null;
      }
      ctx = new AudioCtx();
      gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(0, ctx.currentTime);
      gainNode.connect(ctx.destination);
    }
    return ctx;
  }

  function loadBuffer() {
    if (trimmedBuffer) return Promise.resolve(trimmedBuffer);
    if (loadPromise) return loadPromise;
    const c = ensureContext();
    if (!c) return Promise.resolve(null);
    loadPromise = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
        return res.arrayBuffer();
      })
      .then((ab) => c.decodeAudioData(ab))
      .then((decoded) => {
        const res = trimSilenceBuffer(c, decoded, AUDIO.silenceThreshold);
        trimmedBuffer = res.buffer;
        stats = {
          loaded: true,
          rawDuration: res.rawDuration,
          trimmedDuration: res.trimmedDuration,
          trimmedStartMs: res.trimmedStartMs,
          trimmedEndMs: res.trimmedEndMs,
          error: null
        };
        console.log(
          `[RUN SOUND LOADED] raw=${res.rawDuration}s trimmed=${res.trimmedDuration}s cutStart=${res.trimmedStartMs}ms cutEnd=${res.trimmedEndMs}ms`
        );
        return trimmedBuffer;
      })
      .catch((err) => {
        stats.error = err?.message || String(err);
        console.warn('[RUN SOUND ERROR]', stats.error);
        loadPromise = null;
        return null;
      });
    return loadPromise;
  }

  function stopSourceNow() {
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    if (source) {
      try {
        source.stop();
      } catch {
        // Ignore already-stopped source
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect error
      }
      source = null;
    }
    playing = false;
    fadingOut = false;
    currentGainTarget = 0;
  }

  function startLoop() {
    if (!ctx || !gainNode || !trimmedBuffer || paused || !enabled) return;
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    const now = ctx.currentTime;
    if (!source) {
      const s = ctx.createBufferSource();
      s.buffer = trimmedBuffer;
      s.loop = true;
      s.playbackRate.setValueAtTime(currentRate, now);
      s.connect(gainNode);
      s.start(0);
      source = s;
    }
    playing = true;
    fadingOut = false;
    currentGainTarget = AUDIO.runVolume;
    const g = gainNode.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(AUDIO.runVolume, now + AUDIO.fadeInSec);
  }

  function fadeOutAndStop(dur = AUDIO.fadeOutSec) {
    if (!ctx || !gainNode || !source) {
      playing = false;
      fadingOut = false;
      currentGainTarget = 0;
      return;
    }
    if (fadingOut) return;
    fadingOut = true;
    playing = false;
    currentGainTarget = 0;
    const now = ctx.currentTime;
    const g = gainNode.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + dur);
    if (stopTimer) clearTimeout(stopTimer);
    stopTimer = setTimeout(() => {
      stopTimer = null;
      if (fadingOut) stopSourceNow();
    }, Math.ceil(dur * 1000) + 30);
  }

  async function setEnabled(nextEnabled) {
    enabled = Boolean(nextEnabled);
    if (enabled) {
      const c = ensureContext();
      if (c && c.state === 'suspended' && !paused) {
        try {
          await c.resume();
        } catch {
          // Wait for next gesture
        }
      }
      await loadBuffer();
    } else {
      fadeOutAndStop(AUDIO.fadeOutSec);
    }
    return enabled;
  }

  function setPaused(nextPaused) {
    const p = Boolean(nextPaused);
    if (p === paused) return;
    paused = p;
    if (!ctx) return;
    if (paused) {
      if (gainNode) {
        const now = ctx.currentTime;
        gainNode.gain.cancelScheduledValues(now);
        gainNode.gain.setValueAtTime(0, now);
      }
      stopSourceNow();
      if (ctx.state === 'running') {
        ctx.suspend().catch(() => {});
      }
    } else if (enabled && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  function update(shouldPlay, runTimeScale) {
    if (!enabled || paused || !ctx || !trimmedBuffer) {
      if (source && !fadingOut) fadeOutAndStop(AUDIO.fadeOutSec);
      return;
    }
    const clampedRate = Math.min(AUDIO.maxRate, Math.max(AUDIO.minRate, runTimeScale * AUDIO.baseRate));
    currentRate = clampedRate;
    if (shouldPlay) {
      if (!playing) startLoop();
      if (source) {
        source.playbackRate.setTargetAtTime(currentRate, ctx.currentTime, 0.04);
      }
    } else if (playing) {
      fadeOutAndStop(AUDIO.fadeOutSec);
    }
  }

  function dispose() {
    stopSourceNow();
    if (ctx) {
      ctx.close().catch(() => {});
      ctx = null;
      gainNode = null;
    }
  }

  return {
    setEnabled,
    setPaused,
    update,
    dispose,
    isEnabled: () => enabled,
    getState: () => ({
      enabled,
      paused,
      playing,
      fadingOut,
      playbackRate: Number(currentRate.toFixed(3)),
      gainTarget: Number(currentGainTarget.toFixed(3)),
      url,
      ...stats
    })
  };
}

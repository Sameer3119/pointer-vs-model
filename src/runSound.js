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
  const laughUrl = `${basePath.endsWith('/') ? basePath : `${basePath}/`}sounds/laugh.mp3`;
  const punchUrl = `${basePath.endsWith('/') ? basePath : `${basePath}/`}sounds/punch.mp3`;

  let ctx = null;
  let gainNode = null;
  let source = null;
  let trimmedBuffer = null;
  let loadPromise = null;
  let stopTimer = null;

  // One-shot laugh sound sharing the same AudioContext (kept separate from running loop)
  let laughGainNode = null;
  let laughSource = null;
  let laughBuffer = null;
  let laughLoadPromise = null;
  let laughStopTimer = null;
  let laughDelayTimer = null;
  let laughPlaying = false;
  let laughFadingOut = false;
  let laughPlayCount = 0;
  let laughStats = { loaded: false, rawDuration: 0, trimmedDuration: 0, trimmedStartMs: 0, error: null };

  // One-shot punch sound sharing the same AudioContext (overlapping hits allowed, slight rate variation)
  let punchGainNode = null;
  let punchBuffer = null;
  let punchLoadPromise = null;
  let punchPlayCount = 0;
  let punchLastRate = 1.0;
  const punchActiveSources = new Set();
  let punchStats = { loaded: false, rawDuration: 0, trimmedDuration: 0, trimmedStartMs: 0, error: null };

  let enabled = true;
  let unlocked = false;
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
      laughGainNode = ctx.createGain();
      laughGainNode.gain.setValueAtTime(0, ctx.currentTime);
      laughGainNode.connect(ctx.destination);
      punchGainNode = ctx.createGain();
      punchGainNode.gain.setValueAtTime(AUDIO.punchVolume, ctx.currentTime);
      punchGainNode.connect(ctx.destination);
    }
    return ctx;
  }

  function loadPunchBuffer() {
    if (punchBuffer) return Promise.resolve(punchBuffer);
    if (punchLoadPromise) return punchLoadPromise;
    const c = ensureContext();
    if (!c) return Promise.resolve(null);
    punchLoadPromise = fetch(punchUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${punchUrl}`);
        return res.arrayBuffer();
      })
      .then((ab) => c.decodeAudioData(ab))
      .then((decoded) => {
        const res = trimSilenceBuffer(c, decoded, AUDIO.silenceThreshold);
        punchBuffer = res.buffer;
        punchStats = {
          loaded: true,
          rawDuration: res.rawDuration,
          trimmedDuration: res.trimmedDuration,
          trimmedStartMs: res.trimmedStartMs,
          error: null
        };
        console.log(
          `[PUNCH SOUND LOADED] raw=${res.rawDuration}s trimmed=${res.trimmedDuration}s cutStart=${res.trimmedStartMs}ms`
        );
        return punchBuffer;
      })
      .catch((err) => {
        punchStats.error = err?.message || String(err);
        console.warn('[PUNCH SOUND ERROR]', punchStats.error);
        punchLoadPromise = null;
        return null;
      });
    return punchLoadPromise;
  }

  function stopPunchesNow() {
    for (const s of punchActiveSources) {
      try {
        s.stop();
      } catch {
        // Ignore already stopped
      }
      try {
        s.disconnect();
      } catch {
        // Ignore disconnect
      }
    }
    punchActiveSources.clear();
  }

  function playPunch() {
    if (!enabled || !unlocked || paused) return;
    const c = ensureContext();
    if (!c || !punchGainNode) return;
    const launch = (buf) => {
      if (!buf || !enabled || paused || !ctx || !punchGainNode) return;
      const now = ctx.currentTime;
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.loop = false;
      const rate = AUDIO.punchRateMin + Math.random() * (AUDIO.punchRateMax - AUDIO.punchRateMin);
      punchLastRate = rate;
      s.playbackRate.setValueAtTime(rate, now);
      punchGainNode.gain.setValueAtTime(AUDIO.punchVolume, now);
      s.connect(punchGainNode);
      punchActiveSources.add(s);
      s.onended = () => {
        punchActiveSources.delete(s);
      };
      punchPlayCount++;
      s.start(now);
    };
    if (punchBuffer) {
      launch(punchBuffer);
    } else {
      loadPunchBuffer().then((buf) => launch(buf));
    }
  }

  function loadLaughBuffer() {
    if (laughBuffer) return Promise.resolve(laughBuffer);
    if (laughLoadPromise) return laughLoadPromise;
    const c = ensureContext();
    if (!c) return Promise.resolve(null);
    laughLoadPromise = fetch(laughUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${laughUrl}`);
        return res.arrayBuffer();
      })
      .then((ab) => c.decodeAudioData(ab))
      .then((decoded) => {
        const res = trimSilenceBuffer(c, decoded, AUDIO.silenceThreshold);
        laughBuffer = res.buffer;
        laughStats = {
          loaded: true,
          rawDuration: res.rawDuration,
          trimmedDuration: res.trimmedDuration,
          trimmedStartMs: res.trimmedStartMs,
          error: null
        };
        console.log(
          `[LAUGH SOUND LOADED] raw=${res.rawDuration}s trimmed=${res.trimmedDuration}s cutStart=${res.trimmedStartMs}ms`
        );
        return laughBuffer;
      })
      .catch((err) => {
        laughStats.error = err?.message || String(err);
        console.warn('[LAUGH SOUND ERROR]', laughStats.error);
        laughLoadPromise = null;
        return null;
      });
    return laughLoadPromise;
  }

  function stopLaughNow() {
    if (laughDelayTimer) {
      clearTimeout(laughDelayTimer);
      laughDelayTimer = null;
    }
    if (laughStopTimer) {
      clearTimeout(laughStopTimer);
      laughStopTimer = null;
    }
    if (laughSource) {
      try {
        laughSource.stop();
      } catch {
        // Ignore already-stopped source
      }
      try {
        laughSource.disconnect();
      } catch {
        // Ignore disconnect error
      }
      laughSource = null;
    }
    laughPlaying = false;
    laughFadingOut = false;
  }

  function stopLaugh(dur = AUDIO.laughFadeOutSec) {
    if (laughDelayTimer) {
      clearTimeout(laughDelayTimer);
      laughDelayTimer = null;
    }
    if (!ctx || !laughGainNode || !laughSource) {
      laughPlaying = false;
      laughFadingOut = false;
      return;
    }
    if (laughFadingOut) return;
    laughFadingOut = true;
    laughPlaying = false;
    const now = ctx.currentTime;
    const g = laughGainNode.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + dur);
    if (laughStopTimer) clearTimeout(laughStopTimer);
    laughStopTimer = setTimeout(() => {
      laughStopTimer = null;
      if (laughFadingOut) stopLaughNow();
    }, Math.ceil(dur * 1000) + 30);
  }

  function playLaughOnce() {
    if (!enabled || !unlocked || paused) return;
    const c = ensureContext();
    if (!c || !laughGainNode) return;
    stopLaughNow();
    const launch = (buf) => {
      if (!buf || !enabled || paused || !ctx || !laughGainNode) return;
      const now = ctx.currentTime;
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.loop = false;
      s.connect(laughGainNode);
      s.onended = () => {
        if (laughSource === s) {
          laughSource = null;
          laughPlaying = false;
          laughFadingOut = false;
        }
      };
      laughGainNode.gain.cancelScheduledValues(now);
      laughGainNode.gain.setValueAtTime(AUDIO.laughVolume, now);
      laughSource = s;
      laughPlaying = true;
      laughFadingOut = false;
      laughPlayCount++;
      s.start(now);
    };
    const delayMs = Math.max(0, Math.round((AUDIO.laughStartOffsetSec || 0) * 1000));
    const ready = laughBuffer ? Promise.resolve(laughBuffer) : loadLaughBuffer();
    ready.then((buf) => {
      if (!buf || !enabled || paused) return;
      if (delayMs > 0) {
        laughDelayTimer = setTimeout(() => {
          laughDelayTimer = null;
          launch(buf);
        }, delayMs);
      } else {
        launch(buf);
      }
    });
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
    if (!ctx || !gainNode || !trimmedBuffer || paused || !enabled || !unlocked) return;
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

  async function unlock() {
    if (unlocked) return true;
    const c = ensureContext();
    if (!c) return false;
    unlocked = true;
    if (c.state === 'suspended' && !paused) {
      try {
        await c.resume();
      } catch {
        // Ignore resume failure
      }
    }
    if (enabled) {
      await Promise.all([loadBuffer(), loadLaughBuffer(), loadPunchBuffer()]);
    }
    return true;
  }

  async function setEnabled(nextEnabled) {
    enabled = Boolean(nextEnabled);
    if (enabled) {
      if (!unlocked) {
        await unlock();
        return enabled;
      }
      const c = ensureContext();
      if (c && c.state === 'suspended' && !paused) {
        try {
          await c.resume();
        } catch {
          // Wait for next gesture
        }
      }
      await Promise.all([loadBuffer(), loadLaughBuffer(), loadPunchBuffer()]);
    } else {
      fadeOutAndStop(AUDIO.fadeOutSec);
      stopLaugh(AUDIO.laughFadeOutSec);
      stopPunchesNow();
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
      if (laughGainNode) {
        const now = ctx.currentTime;
        laughGainNode.gain.cancelScheduledValues(now);
        laughGainNode.gain.setValueAtTime(0, now);
      }
      stopLaughNow();
      stopPunchesNow();
      if (ctx.state === 'running') {
        ctx.suspend().catch(() => {});
      }
    } else if (enabled && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  function update(shouldPlay, stepRate) {
    if (!enabled || !unlocked || paused || !ctx || !trimmedBuffer) {
      if (source && !fadingOut) fadeOutAndStop(AUDIO.fadeOutSec);
      return;
    }
    const clampedRate = Math.min(AUDIO.maxRate, Math.max(AUDIO.minRate, stepRate));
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
    stopLaughNow();
    stopPunchesNow();
    if (ctx) {
      ctx.close().catch(() => {});
      ctx = null;
      gainNode = null;
      laughGainNode = null;
      punchGainNode = null;
    }
  }

  return {
    unlock,
    setEnabled,
    setPaused,
    update,
    playLaughOnce,
    stopLaugh,
    playPunch,
    dispose,
    isEnabled: () => enabled,
    isUnlocked: () => unlocked,
    getState: () => ({
      enabled,
      unlocked,
      paused,
      playing,
      fadingOut,
      playbackRate: Number(currentRate.toFixed(3)),
      gainTarget: Number(currentGainTarget.toFixed(3)),
      url,
      laugh: {
        playing: laughPlaying,
        fadingOut: laughFadingOut,
        playCount: laughPlayCount,
        url: laughUrl,
        ...laughStats
      },
      punch: {
        activeCount: punchActiveSources.size,
        playCount: punchPlayCount,
        lastRate: Number(punchLastRate.toFixed(3)),
        url: punchUrl,
        ...punchStats
      },
      ...stats
    })
  };
}

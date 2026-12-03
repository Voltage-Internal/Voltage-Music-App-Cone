// Voltage Player's YouTube audio resolver. Voltage injects this into a hidden window that opens
// https://www.youtube.com/robots.txt, a plain text page that runs none of YouTube's scripts but
// gives this code youtube.com's origin, which Google's BotGuard checks.
//
// For each song the Rust side asks for, it makes a YouTube player request with youtubei.js,
// streams the song's AAC audio over YouTube's SABR protocol with googlevideo, and hands every
// chunk to Rust, which plays it as it arrives. YouTube needs a proof-of-origin token for this,
// minted with bgutils-js from Google's BotGuard script. Built from public MIT libraries and their
// documented examples.

import { Innertube, Platform, Constants, UniversalCache, YTNodes } from 'youtubei.js/web';
import { SabrStream } from 'googlevideo/sabr-stream';
import { buildSabrFormat, EnabledTrackTypes } from 'googlevideo/utils';
import { BotGuardClient } from 'bgutils-js/botguard';
import { WebPoMinter } from 'bgutils-js/webpo';
import { buildURL, getHeaders, parseLooseJSON } from 'bgutils-js/utils';

const REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

// youtubei.js evaluates small pieces of YouTube's player script to unscramble stream links.
Platform.shim.eval = async (data) => new Function(data.output)();

// ---------------------------------------------------------------------------
// Session: one Innertube client and one BotGuard token minter, renewed before they expire.
// ---------------------------------------------------------------------------
let session = null;

// The token minter. Uses the BotGuard challenge YouTube puts in its own homepage: tokens from
// Google's generic challenge endpoint leave streams stuck at "attestation pending".
async function newMinter() {
  const html = await (await fetch('https://www.youtube.com/')).text();
  const ytcfg = html.match(/ytcfg\.set\(({.+?})\);/s)?.[1];
  if (ytcfg) window.yt = { config_: JSON.parse(ytcfg) };
  const attestation = html.match(/window\.ytAtN\(\s*({[\s\S]*?})\s*\)/)?.[1];
  const challenge = attestation && parseLooseJSON(attestation).R?.bgChallenge;
  if (!challenge) throw new Error('YouTube sent no BotGuard challenge');
  // BotGuard's script lives on www.google.com; a script tag loads it where fetch can't (CORS).
  const src = `https:${challenge.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue}`;
  await new Promise((ok, fail) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = ok;
    el.onerror = () => fail(new Error('Could not load the BotGuard script'));
    document.documentElement.append(el);
  });
  const client = await BotGuardClient.create({ program: challenge.program, globalName: challenge.globalName, globalObject: window });
  const signals = [];
  const snapshot = await client.snapshot({ webPoSignalOutput: signals });
  const res = await fetch(buildURL('GenerateIT', true), { method: 'POST', headers: getHeaders(), body: JSON.stringify([REQUEST_KEY, snapshot]) });
  const [integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken] = await res.json();
  const minter = await WebPoMinter.create({ integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken }, signals);
  return { minter, renewAt: Date.now() + Math.max(600, (estimatedTtlSecs || 3600) - (mintRefreshThreshold || 300)) * 1000 };
}

async function getSession() {
  if (session && Date.now() < session.renewAt) return session;
  const yt = await Innertube.create({ fetch: (u, i) => fetch(u, i), cache: new UniversalCache(false), retrieve_player: true });
  const { minter, renewAt } = await newMinter();
  session = { yt, minter, renewAt };
  return session;
}

async function playerRequest(yt, videoId, reloadPlaybackContext) {
  const endpoint = new YTNodes.NavigationEndpoint({ watchEndpoint: { videoId } });
  const playbackContext = {
    contentPlaybackContext: { vis: 0, splay: false, signatureTimestamp: yt.session.player?.signature_timestamp },
  };
  if (reloadPlaybackContext) playbackContext.reloadPlaybackContext = reloadPlaybackContext;
  return endpoint.call(yt.actions, { playbackContext, contentCheckOk: true, racyCheckOk: true, client: 'WEB', parse: true });
}

async function streamInfo(yt, pr) {
  return {
    serverAbrStreamingUrl: await yt.session.player?.decipher(pr.streaming_data?.server_abr_streaming_url),
    videoPlaybackUstreamerConfig: pr.player_config?.media_common_config.media_ustreamer_request_config?.video_playback_ustreamer_config,
  };
}

// ---------------------------------------------------------------------------
// Jobs: Rust asks for a song, this streams it back chunk by chunk.
// ---------------------------------------------------------------------------
const jobs = new Map();

async function run(job, videoId) {
  let sabr = null;
  jobs.set(job, () => sabr?.abort());
  try {
    const { yt, minter } = await getSession();
    const pr = await playerRequest(yt, videoId);
    const status = pr.playability_status?.status;
    if (status !== 'OK') throw new Error(pr.playability_status?.reason || `YouTube won't play this (${status})`);
    const { serverAbrStreamingUrl, videoPlaybackUstreamerConfig } = await streamInfo(yt, pr);
    if (!serverAbrStreamingUrl || !videoPlaybackUstreamerConfig) throw new Error('No SABR stream for this song');

    // A token on the very first request; without one YouTube asks the stream to wait ~5 s first.
    const token = await minter.mint(videoId);
    sabr = new SabrStream({
      // Wrapped: SabrStream calls this as a method, which a bare `fetch` rejects in browsers.
      fetchFunction: (u, i) => fetch(u, i),
      poToken: btoa(String.fromCharCode(...token)),
      videoId,
      formats: pr.streaming_data?.adaptive_formats.map(buildSabrFormat) || [],
      serverAbrStreamingUrl,
      videoPlaybackUstreamerConfig,
      clientInfo: {
        clientName: parseInt(Constants.CLIENT_NAME_IDS[yt.session.context.client.clientName]),
        clientVersion: yt.session.context.client.clientVersion,
      },
      callbacks: {
        onMintPoToken: () => minter.mint(videoId),
        onReloadPlayerResponse: async (ctx) => streamInfo(yt, await playerRequest(yt, videoId, ctx)),
      },
    });
    if (!jobs.has(job)) return; // cancelled while starting
    const { audioStream, selectedFormats } = sabr.start({
      audioPreferences: { container: 'mp4' },
      enabledTrackTypes: EnabledTrackTypes.AUDIO_ONLY,
    });
    const total = Number(selectedFormats.audioFormat.contentLength) || null;
    await invoke('sabr_meta', { job, total });
    const reader = audioStream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // false: Rust no longer wants this song (skipped), so stop downloading it.
      const wanted = await invoke('sabr_chunk', value, { headers: { 'x-job': String(job) } });
      if (!wanted || !jobs.has(job)) { await sabr.abort(); return; }
    }
    await invoke('sabr_end', { job, error: null });
  } catch (e) {
    if (jobs.has(job)) await invoke('sabr_end', { job, error: String(e?.message || e) }).catch(() => {});
  } finally {
    jobs.delete(job);
  }
}

listen('sabr-start', (e) => { run(e.payload.job, e.payload.id); });
listen('sabr-cancel', (e) => {
  const abort = jobs.get(e.payload);
  jobs.delete(e.payload);
  abort?.();
});

// Get the session ready, then tell Rust songs can come this way. Until then, and whenever this
// fails, Rust plays songs through yt-dlp as before.
(async function warmUp(delay = 30_000) {
  try {
    await getSession();
    await invoke('sabr_ready', { ready: true });
  } catch (e) {
    await invoke('sabr_ready', { ready: false, error: String(e?.message || e) }).catch(() => {});
    setTimeout(() => warmUp(Math.min(delay * 2, 600_000)), delay);
  }
})();

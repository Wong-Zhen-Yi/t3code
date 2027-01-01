import { DeviceSimulatorAction } from "@t3tools/contracts/deviceSimulator";
import * as Schema from "effect/Schema";
import { msg, type M, type Msg } from "gt-i18n";

const isAction = Schema.is(DeviceSimulatorAction);

export function simulatorMessage(data: unknown): DeviceSimulatorAction | "ready" | null {
  if (typeof data !== "string" || data.length > 25_000) return null;
  try {
    const input: unknown = JSON.parse(data);
    return input === "ready" || isAction(input) ? input : null;
  } catch {
    return null;
  }
}

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function deviceSimulatorDocument(m: M): string {
  const label = (message: string | Msg) => escapeHtml(m(message));
  // oxlint-disable-next-line t3code/no-untranslated-copy -- visible strings in this document are translated by label.
  return `<!doctype html>
<html>
<head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
:root { color-scheme: light dark; font: 14px system-ui, sans-serif; color: CanvasText; background: Canvas }
* { box-sizing: border-box }
body { margin: 0; height: 100dvh; display: grid; grid-template-rows: auto auto minmax(0, 1fr) auto }
form, nav { display: flex; gap: 6px; padding: 8px; align-items: center }
nav { flex-wrap: wrap; padding-top: 0; border-bottom: 1px solid color-mix(in srgb, CanvasText 15%, transparent) }
button, input, select { font: inherit; color: inherit; background: Canvas; border: 1px solid color-mix(in srgb, CanvasText 24%, transparent); border-radius: 6px; min-height: 34px; padding: 4px 8px }
button { cursor: pointer } input { flex: 1; min-width: 0 } select { max-width: 100% }
main { display: grid; place-items: center; overflow: hidden; padding: 12px; background: color-mix(in srgb, CanvasText 6%, Canvas) }
main > * { grid-area: 1 / 1; max-width: 100%; max-height: 100%; min-width: 0; min-height: 0 }
img { display: block; width: auto; height: auto; border-radius: 8px; outline-offset: 3px; touch-action: none; user-select: none }
[hidden] { display: none !important }
#empty { margin: 0; text-align: center }
#error { display: block; padding: 8px; overflow-wrap: anywhere }
#error:empty { display: none }
</style>
</head>
<body>
<form id="address">
  <input id="url" aria-label="${label(msg("Website URL"))}" placeholder="http://localhost:5173" type="url" required autocapitalize="none" spellcheck="false">
  <button id="open" type="submit">${label(msg("Open"))}</button>
</form>
<nav>
  <select id="model" aria-label="${label(msg("iPhone model"))}"></select>
  <button id="back" title="${label(msg("Back"))}" aria-label="${label(msg("Back"))}">←</button>
  <button id="reload" title="${label(msg("Reload"))}" aria-label="${label(msg("Reload"))}">↻</button>
  <button id="rotate" aria-pressed="false">${label(msg("Rotate"))}</button>
  <button id="appearance" aria-pressed="false">${label(msg("Dark mode"))}</button>
  <button id="motion" aria-pressed="false">${label(msg("Reduce motion"))}</button>
  <button id="close">${label(msg("Close website"))}</button>
</nav>
<main>
  <p id="empty">${label(msg("Enter a website URL to preview it in iPhone WebKit."))}</p>
  <img id="screen" alt="${label(msg("Live website preview"))}" tabindex="0" draggable="false" hidden>
</main>
<div>
  <output id="error" role="status"></output>
  <form id="typing" hidden>
    <input id="text" aria-label="${label(msg("Type into the website"))}" placeholder="${label(msg("Type into the website"))}" autocomplete="off">
    <button type="submit">${label(msg("Send"))}</button>
  </form>
</div>
<script>
const byId = (name) => document.getElementById(name);
const screen = byId('screen');
const model = byId('model');
const url = byId('url');
let profile = null;
let allowed = false;
let pending = false;
let seenUrl = null;
let models = [];

function send(message) {
  const payload = JSON.stringify(message);
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(payload);
  else window.parent.postMessage(payload, '*');
}
function act(tag, fields = {}) {
  if (allowed && !pending) send({ _tag: tag, ...fields });
}
function update(message) {
  allowed = message.allowed;
  pending = message.pending;
  byId('error').textContent = message.error || '';
  if (message.frame) {
    const frame = message.frame;
    profile = frame.profile;
    if (models.join() !== frame.models.join()) {
      models = frame.models;
      const selection = model.value || 'iPhone 15';
      model.replaceChildren(...models.map((name) => new Option(name, name)));
      if (models.includes(selection)) model.value = selection;
    }
    if (profile) model.value = profile.name;
    if (frame.url && frame.url !== seenUrl && document.activeElement !== url) url.value = frame.url;
    seenUrl = frame.url;
    screen.hidden = !frame.jpeg;
    if (frame.jpeg) {
      const src = 'data:image/jpeg;base64,' + frame.jpeg;
      if (screen.getAttribute('src') !== src) screen.src = src;
    } else screen.removeAttribute('src');
    byId('empty').hidden = Boolean(frame.jpeg);
  }
  byId('typing').hidden = !profile;
  for (const button of document.querySelectorAll('nav button')) button.disabled = !allowed || !profile || pending;
  byId('open').disabled = !allowed || !models.length || pending;
  model.disabled = !allowed || !models.length || pending;
  byId('rotate').setAttribute('aria-pressed', String(profile?.landscape === true));
  byId('appearance').setAttribute('aria-pressed', String(profile?.appearance === 'dark'));
  byId('motion').setAttribute('aria-pressed', String(profile?.reducedMotion === 'reduce'));
}
function receive(event) {
  if (!window.ReactNativeWebView && event.source !== window.parent) return;
  const value = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
  if (value?.kind === 'deviceSimulator') update(value);
}
window.addEventListener('message', receive);
document.addEventListener('message', receive);
byId('address').onsubmit = (event) => {
  event.preventDefault();
  if (profile) act('navigate', { url: url.value });
  else act('open', { url: url.value, device: model.value });
};
model.onchange = () => { if (profile) act('configure', { device: model.value }); };
byId('back').onclick = () => act('back');
byId('reload').onclick = () => act('reload');
byId('rotate').onclick = () => act('configure', { landscape: !profile.landscape });
byId('appearance').onclick = () => act('configure', { appearance: profile.appearance === 'dark' ? 'light' : 'dark' });
byId('motion').onclick = () => act('configure', { reducedMotion: profile.reducedMotion === 'reduce' ? 'no-preference' : 'reduce' });
byId('close').onclick = () => act('close');
byId('typing').onsubmit = (event) => {
  event.preventDefault();
  const input = byId('text');
  if (input.value) act('type', { text: input.value });
  input.value = '';
};
let start = null;
screen.onpointerdown = (event) => {
  screen.setPointerCapture(event.pointerId);
  start = { x: event.clientX, y: event.clientY };
};
screen.onpointercancel = () => { start = null; };
screen.onpointerup = (event) => {
  if (!start || !profile) return;
  const rect = screen.getBoundingClientRect();
  const scaleX = profile.viewport.width / rect.width;
  const scaleY = profile.viewport.height / rect.height;
  const dx = start.x - event.clientX;
  const dy = start.y - event.clientY;
  start = null;
  if (Math.hypot(dx, dy) > 8) act('scroll', { dx: dx * scaleX, dy: dy * scaleY });
  else act('tap', { x: (event.clientX - rect.left) * scaleX, y: (event.clientY - rect.top) * scaleY });
};
let wheelX = 0, wheelY = 0, wheelTimer;
screen.addEventListener('wheel', (event) => {
  event.preventDefault();
  wheelX += event.deltaX;
  wheelY += event.deltaY;
  if (wheelTimer === undefined) wheelTimer = setTimeout(() => {
    act('scroll', { dx: wheelX, dy: wheelY });
    wheelX = 0;
    wheelY = 0;
    wheelTimer = undefined;
  }, 90);
}, { passive: false });
screen.onkeydown = (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.key === 'Tab' || event.key === 'Escape') return;
  event.preventDefault();
  if (event.key.length === 1) act('type', { text: event.key });
  else act('press', { key: event.key });
};
send('ready');
</script>
</body></html>`;
}

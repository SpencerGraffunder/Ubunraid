// pages/apps.js — #/Apps: nav parity stub (community app feed is planned).
import { icon } from '../icons.js';

export const title = () => 'Apps';

export function render() {
  return `<div class="card"><div class="card-head"><h2>${icon('apps')} Apps</h2>
      <span class="sep"></span><span class="sub">community app feed</span></div>
    <div class="empty cta">${icon('apps', 'big-ico')}
      <h3>App feed is planned</h3>
      <p>Unraid's Community Applications is a closed, curated store — Ubunraid will never talk to it. The plan is a
      local, auditable template list: a git or HTTPS feed of JSON app templates rendered into the Docker “Add
      Container” form, with an explicit install log.</p>
      <div class="row" style="justify-content:center">
        <a class="btn" href="#/Docker">${icon('docker')} Use Docker templates instead</a>
        <a class="btn sec" href="#/Settings/docker">Docker settings</a></div>
      <div class="row" style="justify-content:center;margin-top:.6rem">
        <input type="search" disabled placeholder="search the app feed (disabled)" style="max-width:24rem">
      </div>
      <p class="tiny muted">What a template will look like: name, image, icon, port/volume/env defaults,
      host path hints, and a support link — all reviewed on install, nothing executed silently.</p></div></div>`;
}

export function subnav() {
  return `<span class="chip">0 templates cached</span><span class="chip">feed: none configured</span>
    <span class="sep"></span><span class="soon">planned</span>`;
}

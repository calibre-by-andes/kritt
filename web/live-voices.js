// Voices in the live transcript. The speech service gives each distinct voice on the call (or on one recorder) an anonymous id
// (spk_0, spk_1, ...), valid inside this meeting only. The seller can click a voice, give it a first name and say which side it is on.
// Unnamed voices read "Speaker 1", "Speaker 2" with the side guess. Nothing about the voice itself is kept: no features, no gender, no tone.
import { sideOf } from "./coach-core.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const isVoice = (s) => /^spk_\d{1,3}$/.test(s || "");
export const voiceLabel = (spk) => `Speaker ${Number(String(spk).slice(4)) + 1}`;
const SIDE = { seller: "Our side", client: "Client" };

/** A transcript entry for a live line event, before the voice list is applied. */
export function liveLine(segment, voices = []) {
  const side = sideOf(segment, voices);
  const voice = isVoice(segment.speaker);
  const own = !voice && segment.speaker && !/^(client|speaker|spk)/i.test(segment.speaker) ? segment.speaker : "Client";
  return { id: segment.id, side, speaker: voice ? voiceLabel(segment.speaker) : side === "seller" ? "You" : own, ...(voice ? { spk: segment.speaker } : {}), text: segment.text };
}

/** The line as the seller's naming and the model's guess say it should read. Lines with no voice id are returned as they are. */
export function withVoice(line, voices = []) {
  if (!line.spk) return line;
  const v = voices.find((x) => x.spk === line.spk);
  const side = v ? (v.side === "seller" ? "seller" : "client") : "client";
  return { ...line, side, speaker: v?.name || v?.label || voiceLabel(line.spk), voice: { spk: line.spk, side, guess: !v?.side_set } };
}

/** The speaker name of a voice line: a button that opens the naming form, with the side beside it ("Client?" while it is a guess). */
export function whoHtml(line) {
  const v = line.voice;
  if (!v) return esc(line.speaker);
  return `<button type="button" class="who voice" data-spk="${esc(v.spk)}" aria-label="Name this voice and set its side">${esc(line.speaker)}</button> <span class="vside">${esc(SIDE[v.side])}${v.guess ? "?" : ""}</span>`;
}

/** The inline form under a line: first name and side. */
export function voiceFormHtml(spk, voices = [], people = []) {
  const v = voices.find((x) => x.spk === spk) || {};
  const side = v.side === "seller" ? "seller" : "client";
  const radio = (value) => `<label class="radio"><input type="radio" name="side" value="${value}" ${side === value ? "checked" : ""}> ${SIDE[value]}</label>`;
  return `<form class="voice-edit" data-spk="${esc(spk)}"><label class="f"><span>First name</span><input name="name" maxlength="40" autocomplete="off" list="vf-people" value="${esc(v.name || "")}"></label><datalist id="vf-people">${people.map((p) => `<option value="${esc(p.name)}">${esc(p.role || "")}</option>`).join("")}</datalist><fieldset><legend class="hint">${esc(voiceLabel(spk))} is on</legend>${radio("seller")}${radio("client")}</fieldset><p class="row"><button type="submit">Save</button> <button type="button" class="ghost" data-cancel>Cancel</button></p></form>`;
}

/** Wire the naming form on a log element. `post(body)` returns the new voice list; `changed()` redraws. */
export function wireVoices({ log, voices, post, changed, fail, people = () => [] }) {
  log.addEventListener("click", (e) => {
    const t = e.target.closest?.("button.voice, [data-cancel]");
    if (!t) return;
    log.querySelectorAll(".voice-edit").forEach((f) => f.remove());
    if (t.matches("[data-cancel]")) return;
    const spk = t.dataset.spk;
    const row = t.closest(".msg");
    row.insertAdjacentHTML("afterend", voiceFormHtml(spk, voices(), people()));
    log.querySelector(".voice-edit input[name=name]")?.focus();
  });
  // A name that is an attendee's offers that person's side, until the seller picks one themselves.
  log.addEventListener("input", (e) => {
    const form = e.target.closest?.(".voice-edit");
    if (!form || e.target.name !== "name") return;
    const first = (s) => String(s).trim().toLowerCase().split(/\s+/)[0];
    const hits = people().filter((p) => p.name.toLowerCase() === e.target.value.trim().toLowerCase() || first(p.name) === first(e.target.value));
    const side = hits.length === 1 ? { client: "client", us: "seller" }[hits[0].side] : "";
    const radio = side && form.querySelector(`input[name=side][value=${side}]`);
    if (radio) radio.checked = true;
  });
  log.addEventListener("submit", async (e) => {
    const form = e.target.closest?.(".voice-edit");
    if (!form) return;
    e.preventDefault();
    try {
      const body = { spk: form.dataset.spk, name: form.elements.name.value, side: form.elements.side.value };
      changed(await post(body));
    } catch (err) { fail(err); }
  });
}

// The transcript half of the Add a meeting dialog: the text (pasted, or read from an uploaded .txt, .md, .vtt, .srt or .docx), what Kritt
// found in it, who spoke, the date, title and language. The text goes to this server only; nothing is kept in the browser.
import { LANGS } from "/i18n.js";
import { esc, api } from "/deals-util.js";

export const MAX = 300000;
const nowLocal = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
const FORMAT = { vtt: "WebVTT captions", srt: "SRT captions", labelled: "speaker labels", headed: "speaker headings", plain: "plain text" };

/**
 * Draws the transcript fields into root. ctx: { me, people() -> [{ name, job_title }] (the company's people, for naming voices),
 * showText (the paste box), onText(text) }. Returns { text(), setText(t), parsed(), error, body(deal) }.
 */
export function mountTranscript(root, ctx) {
  const st = { text: "", parsed: null };
  let timer = 0;
  let seq = 0;
  const q = (s) => root.querySelector(s);
  const say = (sel, msg) => { const el = q(sel); if (el) el.textContent = msg || ""; };
  const langs = `<option value="auto" selected>Auto (detect)</option>${LANGS.map((l) => `<option value="${esc(l.code)}">${esc(l.native)}</option>`).join("")}`;
  root.innerHTML = `${ctx.showText ? `<label id="am-textlabel"><span>Paste the text</span><textarea id="am-text" rows="9" maxlength="${MAX}" placeholder="Paste a transcript here. Speaker labels and timestamps are read when present."></textarea></label>` : ""}
    <p class="hint num" id="am-count"></p><p id="am-found" class="hint"></p><p class="error" id="am-parseerr" role="alert"></p>
    <div class="grid2">
      <label><span>Date and time</span><input id="am-when" type="datetime-local" value="${nowLocal()}" /></label>
      <label><span>Meeting language</span><select id="am-lang">${langs}</select></label>
      <label style="grid-column: 1 / -1"><span>Title</span><input id="am-title" maxlength="120" placeholder="Filled from the deal and date if empty" /></label>
    </div>
    <div id="am-spk" hidden></div>`;

  const counted = () => say("#am-count", `${st.text.length.toLocaleString("en")} of ${MAX.toLocaleString("en")} characters${st.text.length > MAX ? ". Too long, split it into parts." : ""}`);
  const schedule = (delay = 450) => { clearTimeout(timer); timer = setTimeout(parse, delay); };

  async function parse() {
    const mine = ++seq;
    if (!st.text.trim()) { st.parsed = null; say("#am-found", ""); return speakers(); }
    try {
      const p = await api("/api/intake/parse", { method: "POST", body: { text: st.text } });
      if (mine !== seq) return;
      st.parsed = p;
      say("#am-parseerr", p.too_many_lines ? "That is too many lines for one meeting. Split the transcript into parts." : "");
      say("#am-found", `Read as ${FORMAT[p.format]}: ${p.line_count} lines${p.has_speakers ? `, ${p.speakers.length} speaker${p.speakers.length === 1 ? "" : "s"}` : ", no speaker labels"}.`);
      speakers();
    } catch (error) {
      if (mine === seq) { st.parsed = null; say("#am-found", ""); say("#am-parseerr", error.message); speakers(); }
    }
  }

  /** The "who spoke" rows. Redrawn when the text or the company changes; what was typed stays. */
  function speakers() {
    const p = st.parsed;
    const box = q("#am-spk");
    box.hidden = !p?.has_speakers;
    if (!p?.has_speakers) { box.innerHTML = ""; return; }
    const keep = Object.fromEntries([...box.querySelectorAll(".spk")].map((r) => [r.dataset.label, { role: r.querySelector("select").value, name: r.querySelector("[data-name]").value, title: r.querySelector("[data-title]").value }]));
    const people = ctx.people();
    const me = (ctx.me?.user?.name || "").toLowerCase().split(/\s+/).filter((x) => x.length > 2);
    box.innerHTML = `<fieldset><legend>Who spoke</legend><p class="hint">Mark which voices are you and which are the client. Name the client voices to link them to people in Twenty.</p>
      <datalist id="am-people">${people.map((x) => `<option value="${esc(x.name)}">${esc(x.job_title)}</option>`).join("")}</datalist>
      ${p.speakers.map((s) => {
        const k = keep[s.label];
        const role = k ? k.role : me.some((m) => s.label.toLowerCase().includes(m)) ? "seller" : "client";
        return `<div class="spk" data-label="${esc(s.label)}"><div><b>${esc(s.label)}</b> <span class="hint num">${s.lines} ${s.lines === 1 ? "line" : "lines"}</span><br><span class="hint">${esc(s.sample)}</span></div>
          <select aria-label="Who is ${esc(s.label)}"><option value="client" ${role === "client" ? "selected" : ""}>Client</option><option value="seller" ${role === "seller" ? "selected" : ""}>Us</option></select>
          <input data-name list="am-people" placeholder="Name" aria-label="Name for ${esc(s.label)}" value="${esc(k?.name || "")}" /><input data-title placeholder="Role" aria-label="Role for ${esc(s.label)}" value="${esc(k?.title || "")}" /></div>`;
      }).join("")}</fieldset>`;
    box.querySelectorAll(".spk").forEach((row) => {
      const sel = row.querySelector("select");
      const sync = () => row.querySelectorAll("input").forEach((i) => (i.disabled = sel.value === "seller"));
      sel.onchange = sync;
      sync();
      row.querySelector("[data-name]").onchange = (e) => {
        const hit = people.find((x) => x.name.toLowerCase() === e.target.value.trim().toLowerCase());
        if (hit && !row.querySelector("[data-title]").value) row.querySelector("[data-title]").value = hit.job_title;
      };
    });
  }

  const setText = (text, delay) => {
    st.text = text;
    const box = q("#am-text");
    if (box && box.value !== text) box.value = text;
    counted();
    ctx.onText?.(text);
    schedule(delay);
  };
  const box = q("#am-text");
  if (box) box.oninput = () => setText(box.value);
  counted();

  /** Reads a transcript file into the text. A .docx goes to the server to be unpacked; everything else is read here. */
  async function readFile(f) {
    say("#am-parseerr", "");
    try {
      if (/\.docx$/i.test(f.name)) {
        const out = await api("/api/intake/parse", { method: "POST", body: new Uint8Array(await f.arrayBuffer()), headers: { "x-filename": encodeURIComponent(f.name), "content-type": "application/octet-stream" } });
        setText(out.text, 0);
      } else setText(await f.text(), 0);
    } catch (error) {
      say("#am-parseerr", error.message);
    }
  }

  /** The request for POST /api/intake/boards. `spec` is the deal picker's { workspace, company, deal }. Returns an error message instead of a body when something is missing. */
  function body(spec, force) {
    if (!st.text.trim()) return { error: "Paste or upload a transcript first." };
    if (st.text.length > MAX) return { error: "The transcript is too long. Split it into parts." };
    const rows = [...root.querySelectorAll(".spk")];
    if (st.parsed?.has_speakers && !rows.some((r) => r.querySelector("select").value === "seller")) return { error: "Mark which speaker is you." };
    const speakersOut = {};
    for (const r of rows) speakersOut[r.dataset.label] = { role: r.querySelector("select").value, name: r.querySelector("[data-name]").value.trim(), title: r.querySelector("[data-title]").value.trim() };
    const when = q("#am-when").value ? new Date(q("#am-when").value).toISOString() : undefined;
    return { body: { ...spec, text: st.text, speakers: st.parsed?.has_speakers ? speakersOut : {}, meeting_at: when, title: q("#am-title").value.trim(), language: q("#am-lang").value, force: force || undefined } };
  }

  return { text: () => st.text, setText, readFile, body, redrawSpeakers: speakers, language: () => q("#am-lang").value, error: (m) => say("#am-parseerr", m) };
}

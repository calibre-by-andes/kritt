// Add a prep dossier to a deal from the Case page or the Start meeting dialog: files and/or pasted notes become a prep case linked to
// this deal, and the case model is built through the same routes Prep Studio uses. Works with the iPhone file picker.
import { esc, api } from "/deals-util.js";

const TYPES = ".docx,.pdf,.pptx,.md,.txt";

export const dossierHtml = (id = "dossier") => `<div class="dossier" id="${id}"><p class="hint">Files (docx, pdf, pptx, md, txt) and/or notes. Their text goes to the Anthropic API (US) to build the prep case.</p>
  <input type="file" class="dz-pick" multiple accept="${TYPES}" aria-label="Add files" />
  <textarea class="dz-notes" rows="4" placeholder="Or paste notes here" aria-label="Pasted notes"></textarea>
  <p class="row"><button type="button" class="btn-p dz-go">Add prep dossier</button></p><p class="hint dz-busy" role="status"></p><p class="error dz-err" role="alert"></p></div>`;

/** The deal's own prep case to add to: the newest, so a retry after a failure continues instead of starting over. */
async function targetCase(ws, deal) {
  const list = (await api(`/api/cases?ws=${encodeURIComponent(ws)}&deal=${encodeURIComponent(deal)}`)).cases;
  if (list.length) return list[0].id;
  return (await api("/api/cases", { method: "POST", body: { workspace: ws, opportunity_id: deal } })).case.id;
}

export function wireDossier(root, { ws, deal, onDone }) {
  const q = (c) => root.querySelector(c);
  const busy = (m) => { q(".dz-busy").textContent = m; };
  q(".dz-go").onclick = async () => {
    const files = [...q(".dz-pick").files];
    const notes = q(".dz-notes").value.trim();
    q(".dz-err").textContent = "";
    if (!files.length && !notes) return void (q(".dz-err").textContent = "Pick a file or paste some notes first.");
    q(".dz-go").disabled = true;
    try {
      const id = await targetCase(ws, deal);
      for (let i = 0; i < files.length; i += 1) {
        busy(`Reading ${files.length} file${files.length === 1 ? "" : "s"}… ${i + 1} of ${files.length}`);
        await api(`/api/cases/${id}/files`, { method: "POST", headers: { "x-filename": encodeURIComponent(files[i].name), "content-type": "application/octet-stream" }, body: new Uint8Array(await files[i].arrayBuffer()) });
      }
      if (notes) await api(`/api/cases/${id}/notes`, { method: "POST", body: { title: "Pasted notes", text: notes } });
      busy("Building the prep case. This can take a minute…");
      await api(`/api/cases/${id}/build`, { method: "POST", body: {} });
      busy("");
      await onDone();
    } catch (e) {
      busy("");
      q(".dz-err").textContent = `${e.message} Your files are kept. Press Add prep dossier to try again.`;
      q(".dz-go").disabled = false;
    }
  };
}
export { esc };

// The sign-in, access request, consent, Account and Admin screens of the board app.
import { setNavUser } from "/nav.js";
import { LANGS, CONSENT, nativeName, displayLang, isRtl, browserLang, isLang } from "/i18n.js";
import { app, state, esc, api, boot, navBar, footer } from "/app-core.js";

function signinNotice() {
  const why = new URLSearchParams(location.search).get("signin");
  if (!why) return "";
  const text = why === "cancelled" ? "Sign-in was cancelled." : "Sign-in did not work. Try again.";
  return `<p class="error">${esc(text)}</p>`;
}

function harborButton(next) {
  return state.adapters.oidc_identity
    ? `<a class="btn primary" href="/auth/login?next=${encodeURIComponent(next)}">Sign in</a>`
    : `<p class="hint">OIDC sign-in is not switched on yet.</p>`;
}

export function renderRequestSignIn() {
  app.innerHTML = `
    <div class="auth">
      <p class="mark">Kritt <span>whiteboard</span></p>
      <div class="card">
        <h1>Request access</h1>
        <p class="lede">Kritt is private. Sign in with your identity, then send a request. The owner approves or declines each request by hand.</p>
        ${signinNotice()}
        <div class="actions">${harborButton("/request")}</div>
        <p class="hint">Before you sign in, read the <a href="/privacy">privacy notice</a>.</p>
      </div>
      ${footer()}
    </div>`;
}

export function renderRequest() {
  const me = state.me;
  const status = me.status;
  const body =
    status === "pending"
      ? `<p class="lede">Your request is waiting for the owner. You can close this page. You will get access the next time you sign in after it is approved.</p>`
      : status === "declined"
        ? `<p class="lede">Your last request was declined. You can send a new one.</p>`
        : status === "revoked"
          ? `<p class="lede">Your access was removed. You can send a new request.</p>`
          : `<p class="lede">You are signed in, but you do not have access yet. Send a request and the owner will approve or decline it.</p>`;
  app.innerHTML = `
    <div class="auth">
      <p class="mark">Kritt <span>whiteboard</span></p>
      <div class="card">
        <h1>${status === "pending" ? "Request sent" : "Request access"}</h1>
        <p class="hint">Signed in as ${esc(me.email)}.</p>
        ${body}
        ${status === "pending" ? "" : `<form id="req">
          <label>Note to the owner (optional) <textarea name="note" maxlength="500" rows="3" placeholder="Who you are and why you need access"></textarea></label>
          <div class="actions"><button class="btn primary" type="submit">Send request</button></div>
          <p class="error" id="err"></p>
        </form>`}
        <div class="actions">
          <a class="btn quiet" href="#/account" id="acct">Download or delete my data</a>
          <button class="btn quiet" id="out">Sign out</button>
        </div>
      </div>
      ${footer()}
    </div>`;
  const form = app.querySelector("#req");
  if (form) {
    form.onsubmit = async (event) => {
      event.preventDefault();
      try {
        await api("/api/access/request", { method: "POST", body: { note: new FormData(form).get("note") || "" } });
        await boot();
      } catch (error) {
        app.querySelector("#err").textContent = error.message;
      }
    };
  }
  app.querySelector("#acct").onclick = (event) => {
    event.preventDefault();
    renderAccount();
  };
  app.querySelector("#out").onclick = signOut;
}

async function signOut() {
  await api("/api/auth/logout", { method: "POST", body: {} });
  location.hash = "";
  history.replaceState(null, "", "/");
  await boot();
}

/** Where speech goes, as the consent notice words it. Follows the live speech setting, so the text never names the wrong service. */
function speechWhere() {
  const a = state.adapters || {};
  if (a.stt === "azure") {
    return `Audio goes to Microsoft Azure AI Speech in Sweden to be turned into text${a.stt_backup ? "; if that fails, ElevenLabs Scribe (US) takes over for the rest of that session" : ""}.`;
  }
  return "Audio goes to ElevenLabs Scribe (US by default) to be turned into text.";
}

export function renderConsent() {
  app.innerHTML = `
    <div class="auth">
      <p class="mark">Kritt <span>whiteboard</span></p>
      <div class="card wide">
        <h1>Before you start</h1>
        <p class="lede">Kritt keeps what you put on your boards. Please read this once.</p>
        <ul class="plain">
          <li><strong>Stored:</strong> your name and email from OIDC identity, your boards, notes, transcripts of sessions, consent records, and change history. Audio is stored only if you tick “Keep audio 7 days” for a session; it is deleted after 7 days.</li>
          <li><strong>Sent to other services:</strong> transcript text and board notes go to the Anthropic API (US) to draft board notes. ${esc(speechWhere())} Audio is sent only after you record that the client said yes. Prep documents you upload are stored with the board; their text is sent to the Anthropic API (US) to draft talking points. Documents you add to a meeting prep case are stored with the deal; their text is sent to the Anthropic API (US) to build the case. If you connect Kritt to an AI assistant (for example Claude or ChatGPT), the data you let it read is sent to that assistant's provider under your account with them.</li>
          <li><strong>Where:</strong> Kritt runs where the operator of this server hosts it. Meeting notes you send to your CRM are stored in your company's Twenty workspace, hosted by the operator of this Kritt server.</li>
          <li><strong>How long:</strong> until you delete it. You can download everything or delete everything from your account page at any time.</li>
          <li><strong>Only you</strong> see your boards. The owner of this Kritt server manages who has access.</li>
        </ul>
        <p>Full text: <a href="/privacy" target="_blank" rel="noopener">privacy notice</a>.</p>
        <form id="agree">
          <label><input type="checkbox" name="accept" required /> I have read the privacy notice and want to use Kritt on these terms.</label>
          <div class="actions">
            <button class="btn primary" type="submit">Accept and continue</button>
            <button class="btn quiet" type="button" id="out">Sign out</button>
          </div>
          <p class="error" id="err"></p>
        </form>
      </div>
      ${footer()}
    </div>`;
  app.querySelector("#agree").onsubmit = async (event) => {
    event.preventDefault();
    if (!new FormData(event.target).get("accept")) return;
    try {
      await api("/api/me/consent", { method: "POST", body: { accept: true, version: state.me.privacy_version } });
      await boot();
    } catch (error) {
      app.querySelector("#err").textContent = error.message;
    }
  };
  app.querySelector("#out").onclick = signOut;
}

export async function renderAccount() {
  const me = state.me;
  let mcp = null;
  try {
    mcp = await api("/api/mcp");
  } catch {
    mcp = null;
  }
  let tokens = [];
  const member = me.status === "active" && !me.consent_required;
  if (member) {
    try { tokens = (await api("/api/tokens")).tokens; } catch { tokens = []; }
  }
  let ask = null;
  if (member && (state.adapters?.crm || []).length) {
    try { ask = await api("/api/ask/usage"); } catch { ask = null; }
  }
  app.innerHTML = `
    ${member ? navBar("account") : ""}
    <header class="ph"><div class="ph-row"><h1>Account</h1><div class="ph-actions"><button class="btn" id="out">Sign out</button></div></div><p class="ph-sub hint">Signed in as ${esc(me.email)}.</p></header>
    <div class="list">
      ${member ? "" : `<p class="mark">Kritt</p>`}
      <div class="panel">
        ${member ? tokenSection(tokens) : ""}
        ${ask ? askSpendSection(ask) : ""}
        <h2>Your data</h2>
        <p class="lede">A zip file with all your boards, notes, transcripts, consent records and history (export.json), plus any audio still kept.</p>
        <div class="actions"><a class="btn" href="/api/me/export" download>Download my data</a></div>
        ${mcp ? connectorSection(mcp) : ""}
        <h2>Delete everything</h2>
        <p class="lede">This permanently deletes your account, every board, note, transcript and kept recording on this server. It cannot be undone. Data already sent to Anthropic, Microsoft or ElevenLabs is covered by their own retention terms.</p>
        <form id="del">
          <label>Type your email to confirm <input name="confirm" autocomplete="off" placeholder="${esc(me.email)}" /></label>
          <div class="actions"><button class="btn clay" type="submit">Delete all my data</button></div>
          <p class="error" id="err"></p>
        </form>
      </div>
      ${footer()}
    </div>`;
  app.querySelector("#out").onclick = signOut;
  if (ask?.owner) wireAskCaps();
  if (member) wireTokens();
  if (mcp) wireConnector(mcp);
  app.querySelector("#del").onsubmit = async (event) => {
    event.preventDefault();
    const confirmText = new FormData(event.target).get("confirm");
    if (!window.confirm("Delete all your Kritt data now? This cannot be undone.")) return;
    try {
      await api("/api/me", { method: "DELETE", body: { confirm: confirmText } });
      location.hash = "";
      app.innerHTML = `<div class="auth"><div class="card"><h1>Deleted</h1><p class="lede">Your account and data were deleted from this server.</p><a class="btn" href="/">Done</a></div></div>`;
    } catch (error) {
      app.querySelector("#err").textContent = error.message;
    }
  };
}

function tokenSection(tokens) {
  return `<h2>Bot token</h2>
        <p class="lede">Other agents send <code>Authorization: Bearer kritt_…</code>. The token is shown once.</p>
        <form id="tok" class="actions"><input name="label" placeholder="Label, for example night bot" aria-label="Token label" /><button class="btn" type="submit">Create token</button></form>
        ${state.tokenOnce ? `<p class="token-once">${esc(state.tokenOnce)}</p>` : ""}
        <ul class="plain">${tokens.map((token) => `<li>${esc(token.label)} <button class="btn tiny" data-del="${esc(token.id)}">Revoke</button></li>`).join("")}</ul>`;
}

function wireTokens() {
  app.querySelector("#tok").onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    const created = await api("/api/tokens", { method: "POST", body: { label: data.get("label") } });
    state.tokenOnce = created.token;
    renderAccount();
  };
  for (const button of app.querySelectorAll("[data-del]")) {
    button.onclick = async () => {
      await api(`/api/tokens/${button.dataset.del}`, { method: "DELETE" });
      renderAccount();
    };
  }
}

function connectorSection(mcp) {
  const when = (value) => (value ? esc(String(value).slice(0, 16).replace("T", " ")) : "never");
  const connections = mcp.connections.length
    ? `<ul>${mcp.connections.map((c) => `<li>${esc(c.client)} <span class="hint">${esc(c.scopes.join(" "))} · connected ${when(c.connected_at)} · last used ${when(c.last_used_at)}</span> <button class="btn tiny" data-revoke="${esc(c.id)}">Revoke</button></li>`).join("")}</ul>`
    : `<p class="hint">No assistant is connected.</p>`;
  const audit = mcp.audit.length
    ? `<table class="access"><thead><tr><th>When</th><th>Assistant</th><th>Tool</th><th>Board</th></tr></thead><tbody>${mcp.audit.map((a) => `<tr><td class="hint">${when(a.at)}</td><td>${esc(a.client)}</td><td>${esc(a.tool)}${a.ok ? "" : " (refused)"}</td><td class="hint">${esc(a.board_id || "")}</td></tr>`).join("")}</tbody></table>`
    : `<p class="hint">No assistant calls yet.</p>`;
  return `
        <h2>Connect Kritt to Claude or ChatGPT</h2>
        <p class="lede">Your assistant reads the meeting from Kritt and uses its own CRM connector, such as HubSpot or Salesforce, to update the CRM under your permissions. Kritt never writes to a CRM.</p>
        <p>Connector URL: ${mcp.connector_url ? `<code id="curl">${esc(mcp.connector_url)}</code> <button class="btn tiny" id="ccopy" type="button">Copy</button>` : `<span class="hint" id="curl">Not available: this server has no public address configured.</span>`}</p>
        <ol class="plain">
          <li><strong>Claude:</strong> Settings, Connectors, Add custom connector, paste the URL.</li>
          <li><strong>ChatGPT:</strong> Settings, Connectors or Apps, add the URL.</li>
          <li><strong>Cursor:</strong> add an entry to <code>~/.cursor/mcp.json</code> (or <code>.cursor/mcp.json</code> in a project) with the connector URL as <code>url</code>, for example <code>{"mcpServers": {"kritt": {"url": "${esc(mcp.connector_url || "")}"}}}</code>, then sign in when Cursor asks.</li>
          <li><strong>Grok:</strong> on grok.com open Connectors, choose New Connector, then Custom, and enter the URL. For the xAI API, add a remote MCP tool to your request with <code>server_url</code> set to the URL and <code>authorization</code> set to a Kritt bot token (<code>kritt_…</code>), which you can create in the Bot token section above.</li>
        </ol>
        <p class="hint">You sign in with your OIDC identity and approve what the assistant may do. The data you let it read is sent to that assistant's provider under your account with them.</p>
        <h3>Connected assistants</h3>
        ${connections}
        <label class="check"><input type="checkbox" id="ctx" ${mcp.transcripts_allowed ? "checked" : ""}/> Allow assistants to read transcripts</label>
        <p class="hint">Off by default. Assistants then only see summaries and notes.</p>
        <h3>Recent assistant activity</h3>
        <p class="hint">The last 20 calls: who, which tool and which board. The content is not logged.</p>
        ${audit}
        <div id="sfbox" hidden></div>
        <p class="error" id="cerr"></p>`;
}

const SF_OUTCOMES = {
  linked: "Salesforce is linked.",
  declined: "Salesforce was not linked: the sign-in was declined.",
  org_mismatch: "That Salesforce org or user is not the one this Kritt server allows.",
  scope_mismatch: "Salesforce granted different permissions than the read-only ones Kritt asks for.",
  invalid_oauth_state: "That Salesforce sign-in expired or does not belong to this browser. Start again.",
  not_available: "Salesforce is not available for this account.",
  disconnect_before_relink: "Salesforce is already linked. Disconnect it first.",
};

/** Read-only Salesforce for an owner's own seat. The routes answer 404 while the server has it off, and the box stays hidden. */
async function wireSalesforce() {
  const box = app.querySelector("#sfbox");
  if (!box) return;
  let status;
  try {
    status = await api("/api/salesforce/status");
  } catch {
    return;
  }
  if (!status.linked && !status.can_link) return;
  const outcome = new URLSearchParams(location.search).get("salesforce");
  const h = Object.assign(document.createElement("h3"), { textContent: "Salesforce (read-only)" });
  const p = Object.assign(document.createElement("p"), { className: "hint" });
  p.textContent = (outcome && Object.hasOwn(SF_OUTCOMES, outcome) && SF_OUTCOMES[outcome]) || (status.linked ? "Linked. Assistants on the connector can read your accounts and open opportunities. Kritt never writes to Salesforce." : "Link your Salesforce so assistants on the connector can read your accounts and open opportunities. Read-only; you can disconnect at any time.");
  box.replaceChildren(h, p);
  if (status.linked) {
    const off = Object.assign(document.createElement("button"), { className: "btn tiny", type: "button", textContent: "Disconnect Salesforce" });
    off.onclick = async () => {
      try {
        const r = await api("/api/salesforce/disconnect", { method: "POST", body: {} });
        p.textContent = r.revocation_confirmed === false ? "Disconnected from Kritt. Salesforce did not confirm the revoke: revoke the grant in Salesforce too." : "Disconnected.";
        off.remove();
      } catch (error) {
        app.querySelector("#cerr").textContent = error.message;
      }
    };
    box.append(off);
  } else {
    box.append(Object.assign(document.createElement("a"), { className: "btn tiny", href: "/salesforce/connect", textContent: "Connect Salesforce" }));
  }
  box.hidden = false;
}

function wireConnector(mcp) {
  void wireSalesforce();
  const fail = (error) => {
    app.querySelector("#cerr").textContent = error.message;
  };
  const copy = app.querySelector("#ccopy");
  if (copy) copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(mcp.connector_url);
      app.querySelector("#ccopy").textContent = "Copied";
    } catch {
      /* the URL is also shown in full */
    }
  };
  app.querySelector("#ctx").onchange = async (event) => {
    try {
      await api("/api/mcp/transcripts", { method: "POST", body: { allowed: event.target.checked } });
    } catch (error) {
      event.target.checked = !event.target.checked;
      fail(error);
    }
  };
  for (const button of app.querySelectorAll("[data-revoke]")) {
    button.onclick = async () => {
      try {
        await api(`/api/mcp/connections/${button.dataset.revoke}`, { method: "DELETE" });
        renderAccount();
      } catch (error) {
        fail(error);
      }
    };
  }
}

export async function renderAdmin() {
  const data = await api("/api/admin/access");
  state.pending = data.pending_count;
  const row = (user) => `
    <tr>
      <td>${esc(user.name)}<div class="hint">${esc(user.email)}${user.owner ? " · owner" : ""}</div></td>
      <td><span class="pill ${user.status === "active" ? "ok" : user.status === "pending" ? "live" : ""}">${esc(user.status)}</span></td>
      <td class="hint">${esc(user.request_note || "")}</td>
      <td class="hint">${esc((user.requested_at || user.created_at || "").slice(0, 16).replace("T", " "))}</td>
      <td class="hint">${esc(String(user.board_count))}</td>
      <td>${user.owner ? "" : [
        user.status !== "active" ? `<button class="btn tiny primary" data-id="${esc(user.id)}" data-d="approve">Approve</button>` : "",
        user.status === "pending" || user.status === "new" ? `<button class="btn tiny" data-id="${esc(user.id)}" data-d="decline">Decline</button>` : "",
        user.status === "active" ? `<button class="btn tiny clay" data-id="${esc(user.id)}" data-d="revoke">Revoke</button>` : "",
      ].join(" ")}</td>
    </tr>`;
  app.innerHTML = `
    ${navBar("admin")}
    <header class="ph"><div class="ph-row"><h1>Admin</h1><div class="ph-actions"><button class="btn" id="out">Sign out</button></div></div></header>
    <div class="list">
      <div class="panel"><h2>Access</h2>
        <p class="lede">${data.pending_count ? `${data.pending_count} request${data.pending_count === 1 ? "" : "s"} waiting.` : "No requests waiting."} Nothing is approved automatically. Revoking signs the person out and removes their bot tokens; their boards stay until they delete them.</p>
        <p class="hint">Request page to share: <code>${esc(location.origin)}/request</code></p>
        <table class="access"><thead><tr><th>Person</th><th>Status</th><th>Note</th><th>Asked</th><th>Boards</th><th></th></tr></thead>
        <tbody>${data.users.map(row).join("")}</tbody></table>
        <p class="error" id="err"></p>
      </div>
      <div class="panel">
        <h2>Merge accounts</h2>
        <p class="lede">Move every board, prep case, CRM link, bot token and assistant grant from one account to another. Nothing is copied or changed except who owns it. The source account is suspended and signed out.</p>
        <form id="merge" class="stack">
          <label>From (source email) <input name="from" type="email" required autocomplete="off" /></label>
          <label>To (target email) <input name="to" type="email" required autocomplete="off" /></label>
          <div><button class="btn" type="submit">Check what would move</button></div>
        </form>
        <div id="mergeOut"></div>
      </div>
      ${footer()}
    </div>`;
  app.querySelector("#out").onclick = signOut;
  wireMerge();
  for (const button of app.querySelectorAll("[data-d]")) {
    button.onclick = async () => {
      if (button.dataset.d === "revoke" && !window.confirm("Revoke this person's access?")) return;
      try {
        await api(`/api/admin/access/${button.dataset.id}`, { method: "POST", body: { decision: button.dataset.d } });
        renderAdmin();
      } catch (error) {
        app.querySelector("#err").textContent = error.message;
      }
    };
  }
}

function wireMerge() {
  const form = app.querySelector("#merge");
  const out = app.querySelector("#mergeOut");
  const table = (title, counts) => `<h2>${esc(title)}</h2><table class="access"><tbody>${Object.entries(counts).map(([name, n]) => `<tr><td>${esc(name)}</td><td>${esc(String(n))}</td></tr>`).join("")}</tbody></table>`;
  const post = async (confirm) => {
    const data = new FormData(form);
    const res = await fetch("/api/admin/users/merge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ from_email: data.get("from"), to_email: data.get("to"), confirm }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    out.innerHTML = "";
    try {
      const { status, body } = await post(false);
      if (status !== 409 || !body.dry_run) throw new Error(body.error || "Could not check the merge.");
      out.innerHTML = `
        <p class="lede">Dry run. ${esc(body.from_email)} to ${esc(body.to_email)}. Nothing has moved yet.</p>
        ${table("Rows that change owner", body.moves)}
        ${table("Rows that move with them", body.travels_with)}
        ${table("Removed (sign-ins)", body.revoked)}
        <p><button class="btn clay" id="mergeGo">Merge now</button></p>
        <p class="error" id="mergeErr"></p>`;
      out.querySelector("#mergeGo").onclick = async () => {
        if (!window.confirm(`Merge ${body.from_email} into ${body.to_email}? ${body.from_email} will be suspended.`)) return;
        try {
          const done = await post(true);
          if (done.status !== 200) throw new Error(done.body.error || "Merge failed.");
          out.innerHTML = `<p class="lede">Merged. ${esc(body.from_email)} is suspended.</p>${table("Rows moved", done.body.moves)}`;
        } catch (error) {
          out.querySelector("#mergeErr").textContent = error.message;
        }
      };
    } catch (error) {
      out.innerHTML = `<p class="error">${esc(error.message)}</p>`;
    }
  };
}

export function renderAuth() {
  const local = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  app.innerHTML = `
    <div class="auth">
      <p class="mark">Kritt <span>whiteboard</span></p>
      <div class="card">
        <h1>Sign in</h1>
        <p class="lede">A board for the conversation you are in. Quotes stay attached to the moment they were said.</p>
        ${signinNotice()}
        <div class="actions">${harborButton("/")}</div>
        <p class="hint">No access yet? <a href="/request">Request access</a>.</p>
        ${state.adapters.password_login ? `<details ${state.adapters.oidc_identity ? "" : "open"}><summary class="hint">Password sign-in (break-glass)</summary>
        <form id="auth">
          ${state.adapters.registration === "closed" ? "" : `<label>Name <input name="name" autocomplete="name" placeholder="Only for a new account" /></label>`}
          <label>Email <input name="email" type="email" required autocomplete="username" /></label>
          <label>Password <input name="password" type="password" required minlength="8" autocomplete="current-password" /></label>
          <div class="actions">
            <button class="btn primary" type="submit" name="mode" value="login">Sign in</button>
            ${state.adapters.registration === "closed" ? "" : `<button class="btn" type="submit" name="mode" value="register">${state.adapters.registration === "request" ? "Ask for an account" : "Create account"}</button>`}
          </div>
          <p class="error" id="err"></p>
          ${local ? `<p class="hint">Seeded local demo, if enabled: demo@kritt.local / kritt-demo. Speech is ${esc(state.adapters.stt)}, model is ${esc(state.adapters.llm)}.</p>` : ""}
        </form></details>` : ""}
      </div>
      ${footer()}
    </div>`;
  const authForm = app.querySelector("#auth");
  if (authForm) authForm.onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    const mode = event.submitter?.value || "login";
    try {
      await api(mode === "register" ? "/api/auth/register" : "/api/auth/login", {
        method: "POST",
        body: { email: data.get("email"), password: data.get("password"), name: data.get("name") },
      });
      await boot();
    } catch (error) {
      app.querySelector("#err").textContent = error.message;
    }
  };
}

/** Ask Kritt spend: what the panel has cost this month and today, and (owner) the caps. */
function askSpendSection(a) {
  const usd = (n) => `$${Number(n).toFixed(Number(n) < 0.1 ? 3 : 2)}`;
  const pct = Math.min(100, a.percent || 0);
  const caps = a.owner
    ? `<form id="askcaps" class="actions"><label>Monthly cap (USD) <input name="monthly" type="number" min="0.01" step="0.01" value="${esc(a.monthly_cap_usd)}" /></label> <label>Daily cap (USD) <input name="daily" type="number" min="0.01" step="0.01" value="${esc(a.daily_cap_usd)}" /></label> <button class="btn" type="submit">Save caps</button> <span class="hint" id="askcapsmsg" role="status"></span></form>`
    : "";
  const k = a.by_kind || {};
  const kinds = k.rehearsal?.calls || k.script?.calls || k.coach?.calls ? `<p class="hint">This month: Ask Kritt ${usd(k.ask?.month_usd || 0)}, rehearsal ${usd(k.rehearsal?.month_usd || 0)}, scripts ${usd(k.script?.month_usd || 0)}, coach ${usd(k.coach?.month_usd || 0)}. Prep Studio rehearsal, scripts and the coach share the Ask Kritt budget.</p>` : "";
  return `<h2>Ask Kritt spend</h2>
    <p class="lede">The Ask panel (press <b>/</b> on any page) uses the Anthropic API. ${usd(a.month_usd)} this month of ${usd(a.monthly_cap_usd)}, ${usd(a.day_usd)} today of ${usd(a.daily_cap_usd)}. At 80% the panel warns, at 100% it uses the small model only, and past 110% it stops answering until the budget resets.</p>
    <div class="ask-bar" role="img" aria-label="${pct}% of the Ask Kritt budget used"><i style="width:${pct}%" class="${esc(a.mode)}"></i></div>
    ${a.message ? `<p class="hint">${esc(a.message)}</p>` : ""}${kinds}${caps}`;
}

function wireAskCaps() {
  const form = app.querySelector("#askcaps");
  if (!form) return;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const msg = app.querySelector("#askcapsmsg");
    try {
      await api("/api/ask/settings", { method: "POST", body: { monthly_cap_usd: Number(data.get("monthly")), daily_cap_usd: Number(data.get("daily")) } });
      msg.textContent = "Saved.";
      renderAccount();
    } catch (error) { msg.textContent = error.message; }
  };
}


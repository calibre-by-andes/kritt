// Account only. Re-read the seller's feed after every decision, including a lost response.
// Record names, values and errors are text. Decisions send the proposal id, never a field value.
const outcomes = {
  linked: "Salesforce is linked.",
  declined: "You declined the Salesforce sign-in.",
  org_mismatch: "That Salesforce org or user is not allowed on this Kritt server.",
  scope_mismatch: "Salesforce granted different permissions than Kritt requested.",
  invalid_oauth_state: "That Salesforce sign-in expired or belongs to another browser. Start again.",
  not_available: "Salesforce is not available for this account.",
  disconnect_before_relink: "Salesforce is already linked. Disconnect it first.",
};
const path = "/api/salesforce/proposals";
const element = (tag, textContent = "", className = "") => Object.assign(document.createElement(tag), { textContent, className });
const button = (label, onclick, primary = false) =>
  Object.assign(element("button", label, primary ? "btn primary" : "btn"), { type: "button", onclick });
const title = { opportunity: "Update opportunity", activity: "Log activity", task: "Create task" };
const fields = {
  NextStep: "Next step", CloseDate: "Close date", StageName: "Stage", WhoId: "Contact ID", WhatId: "Account ID",
  ActivityDate: "Date", Type: "Activity type",
};
const statuses = {
  pending: "Awaiting approval", approved: "Applied", rejected: "Rejected", undone: "Undone",
  applying: "Applying", undoing: "Undo in progress", failed: "Check Salesforce",
};

function valueCell(value) {
  const cell = element("td");
  if (value == null || value === "") cell.append(element("em", value === "" ? "Empty text" : "No value", "hint"));
  else {
    const text = element("bdi", value);
    text.style.whiteSpace = "pre-wrap";
    cell.append(text);
  }
  return cell;
}

function proposal(row, decide) {
  const pending = row.status === "pending";
  const update = row.op === "opportunity";
  const undoable = row.status === "approved" && row.can_undo === true;
  const card = element(pending ? "section" : "details", "", "field");
  card.style.overflowWrap = "anywhere";
  const heading = element(pending ? "h3" : "summary");
  heading.append(element("bdi", row.targetName), " · ", title[row.op], " · ", statuses[row.status] || "Check Salesforce");
  if (undoable) heading.append(element("span", " · Undo available", "hint"));
  const when = new Date(row.undone_at || row.decided_at || row.created_at).toLocaleString();
  card.append(heading, element("p", [row.targetId, row.record_id !== row.targetId && row.record_id, when].filter(Boolean).join(" · "), "hint"));
  const table = element("table", "", "access");
  table.style.display = "table";
  const head = element("tr");
  const field = element("th", "Field");
  field.style.width = update ? "26%" : "34%";
  head.append(field);
  if (update) {
    const before = element("th", "Before");
    before.style.width = "34%";
    head.append(before);
  }
  head.append(element("th", "Proposed"));
  table.append(head);
  for (const [name, value] of Object.entries(row.after)) {
    const tr = element("tr");
    tr.append(element("th", fields[name] || name));
    if (update) tr.append(valueCell(row.before[name]));
    tr.append(valueCell(value));
    table.append(tr);
  }
  card.append(table);
  const actions = element("div", "", "actions");
  if (pending) {
    if (update && Object.hasOwn(row.after, "StageName")) {
      card.append(element("p", "Salesforce may recalculate probability and forecast category. Undo restores their previous values if nobody has changed them since.", "hint"));
    }
    if (row.op === "activity") card.append(element("p", "This logs a completed activity. It sends no email or invitation.", "hint"));
    actions.append(button("Approve", () => decide(row, "approve"), true), button("Reject", () => decide(row, "reject")));
  } else if (undoable) {
    const effect = update ? "Restore the previous opportunity values" : "Delete the Salesforce task created for this " + (row.op === "task" ? "proposal" : "activity");
    actions.append(button("Undo", () => {
      if (window.confirm(`${effect} on ${row.targetName}?`)) return decide(row, "undo");
    }));
  } else if (row.status === "failed") {
    card.append(element("p", "Kritt could not confirm the result. Check Salesforce before proposing the change again.", "error"));
  }
  if (actions.childElementCount) card.append(actions);
  return card;
}

export async function wireSalesforce(box, api, connectorUrl) {
  let status;
  try {
    status = await api("/api/salesforce/status");
  } catch {
    return; // The connector is optional. Its routes return 404 when disabled.
  }
  if (!box.isConnected || (!status.linked && !status.can_link)) return;
  const enabled = status.writes_enabled === true;
  const review = enabled && status.linked && status.usable === true;
  const heading = element("h2", enabled ? "Salesforce" : "Salesforce (read-only)");
  const note = element("p", "", "hint");
  const outcome = new URLSearchParams(location.search).get("salesforce");
  if (Object.hasOwn(outcomes, outcome)) note.textContent = outcomes[outcome];
  const detail = element("p", "Assistants can read your accounts and open opportunities once you connect.", "lede");
  if (status.linked) detail.textContent = status.usable ? "Assistants can read your accounts and open opportunities." : "This connection is unavailable.";
  if (enabled && (!status.linked || review)) detail.textContent += " Kritt writes to Salesforce with your login only when you approve a proposal here.";
  if (review && status.org_id) detail.append(element("span", " · Org " + status.org_id, "hint"));
  box.replaceChildren(heading, detail, note);
  if (review && connectorUrl) {
    const url = connectorUrl;
    const setup = element("p", "Use this connector for Salesforce proposals. ");
    setup.style.overflowWrap = "anywhere";
    const copy = button("Copy URL", async () => {
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Select the URL to copy it";
      }
    });
    copy.className = "btn tiny";
    setup.append(element("code", url), " ", copy, element("br"), "If you connected before Salesforce proposals were available, reconnect Kritt in your assistant. For write access (kritt.write), select ", element("strong", "Allow"), " next to the Salesforce proposal option.");
    box.append(setup);
  }
  box.hidden = false;
  if (!status.linked) {
    box.append(Object.assign(element("a", "Connect Salesforce", "btn"), { href: "/salesforce/connect" }));
    return;
  }

  let busy = false;
  function wait(value) {
    busy = value;
    for (const b of box.querySelectorAll("button")) b.disabled = value;
  }
  const controls = element("div", "", "actions");
  const disconnect = button("Disconnect Salesforce", async () => {
    if (busy || !box.isConnected) return;
    if (enabled && !window.confirm("Disconnect Salesforce? This removes your proposals and undo history from Kritt. Changes already made in Salesforce stay in place.")) return;
    wait(true);
    try {
      const r = await api("/api/salesforce/disconnect", { method: "POST", body: {} });
      note.textContent = r.revocation_confirmed === false ? "Disconnected from Kritt. Revoke the grant in Salesforce too." : "Disconnected.";
      box.replaceChildren(heading, note);
    } catch (error) {
      note.textContent = error.message;
    } finally {
      wait(false);
    }
  });
  if (review) {
    controls.append(button("Refresh proposals", () => load()));
    disconnect.className = "btn quiet";
  }
  controls.append(disconnect);
  box.append(controls);
  if (!review) return;

  const notice = element("p", "", "hint");
  notice.setAttribute("role", "status");
  const feed = element("div");
  box.append(notice, feed);
  async function load(row, action) {
    if (busy || !box.isConnected) return;
    wait(true);
    notice.textContent = row ? "Recording your decision…" : "Refreshing…";
    let error = "";
    try {
      if (row) {
        try {
          await api(`${path}/${encodeURIComponent(row.id)}/${action}`, { method: "POST", body: {} });
        } catch (e) {
          error = e.message || "Could not confirm the result. Check Salesforce.";
        }
      }
      if (!box.isConnected) return;
      const { proposals } = await api(path);
      if (!box.isConnected) return;
      const pending = proposals.filter((p) => p.status === "pending");
      const history = proposals.filter((p) => p.status !== "pending");
      const list = element("div", "", "board-list");
      for (const p of pending) list.append(proposal(p, load));
      if (history.length) list.append(element("h3", "Recent decisions"), element("span", "Expand a decision to see its details. Undo is available for up to 30 days if the record is unchanged.", "hint"));
      for (const p of history) list.append(proposal(p, load));
      feed.replaceChildren(list);
      notice.textContent = error || (pending.length ? `Waiting for your review (${pending.length})` : "No proposals waiting for review.");
    } catch {
      feed.replaceChildren();
      notice.textContent = "Could not refresh proposals. Check Salesforce before trying again.";
    } finally {
      wait(false);
    }
  }
  await load();
}

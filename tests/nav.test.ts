// Shared top bar: links, active state, owner and CRM variants, and the pages that must never carry it.
import "./legacy-seats.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { setNavUser, topbar } from "../web/nav.js";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const read = (name: string) => readFileSync(path.join(web, name), "utf8");
const hrefs = (html: string) => [...html.matchAll(/<nav[^>]*>(.*?)<\/nav>/gs)][0][1].match(/href="[^"]+"/g)!.map((h) => h.slice(6, -1));
const current = (html: string) => [...html.matchAll(/<a href="[^"]+" aria-current="page">([^<]*)/g)].map((m) => m[1]);

test("topbar: wordmark, Deals, What we sell, Add a meeting as the primary action, and the user menu", () => {
  setNavUser(null);
  const html = topbar("deals", "summit", ["harbor", "summit"]);
  assert.deepEqual(hrefs(html), ["/deals?ws=summit", "/sell?ws=summit", "/rota?ws=summit", "/mandate?ws=summit"]);
  assert.match(html, /<a class="mark" href="\/#\/">Kritt<\/a>/);
  assert.match(html, /<button type="button" class="btn-p lnk" data-add-meeting[^>]*>Add a meeting<\/button>/);
  assert.ok(!html.includes("/intake"), "the intake page is gone; the button opens the dialog");
  assert.match(html, /data-current-ws="summit"/);
  assert.match(html, /data-ask/);
  assert.match(html, /<details class="usermenu" data-menu>[\s\S]*<a role="menuitem" href="\/#\/account">Account<\/a>/);
  assert.ok(!html.includes("/#/admin"), "Admin is for the owner");
});

test("topbar: the current page is marked, one at a time, and every deal page lights Deals", () => {
  for (const [active, label] of [["deals", "Deals"], ["cases", "Deals"], ["case", "Deals"], ["triage", "Deals"], ["live", "Deals"], ["prep", "Deals"], ["script", "Deals"], ["rehearse", "Deals"], ["station", "Deals"], ["boards", "Deals"], ["sell", "What we sell"], ["rota", "Rota"], ["mandate", "Mandate"]] as const) {
    assert.deepEqual(current(topbar(active, "harbor", ["harbor"])), [label], active);
  }
  assert.deepEqual(current(topbar("nothing", "harbor", ["harbor"])), []);
  assert.match(topbar("account", "harbor", ["harbor"]), /<summary class="btn-q" aria-current="page"/);
});

test("topbar: no two-button workspace toggle and no workspace tag; the one switcher is mounted into the bar later", () => {
  for (const html of [topbar("deals", "harbor", ["harbor", "summit"]), topbar("deals", "harbor", ["harbor"]), topbar("boards", "harbor", ["harbor", "summit"])]) {
    assert.ok(!/data-ws=|aria-pressed|class="ws"|class="tag"/.test(html), "no toggle markup");
    assert.match(html, /data-kritt-nav data-current-ws="harbor"/);
  }
});

test("topbar: no CRM means no deal pages and no meeting intake, but Boards and the user menu stay", () => {
  const html = topbar("boards", "", []);
  assert.deepEqual(hrefs(html), ["/#/"]);
  assert.deepEqual(current(html), ["Boards"]);
  assert.ok(!html.includes("Add a meeting") && !html.includes("/deals") && html.includes("/#/account"));
});

test("topbar: Admin is for the owner, with the waiting count", () => {
  assert.ok(!topbar("deals", "harbor", ["harbor"]).includes("Admin"));
  setNavUser({ owner: true, name: "Ada Lovelace" }, 3);
  const owner = topbar("admin", "harbor", ["harbor"]);
  assert.match(owner, /href="\/#\/admin" aria-current="page">Admin <span class="navbadge"[^>]*>3<\/span>/);
  assert.match(owner, /<summary class="btn-q" aria-current="page"[^>]*>Ada <span class="navbadge"/);
  setNavUser(null);
});

test("topbar: workspace names are escaped, the station bar collapses and does not stick", () => {
  assert.ok(!topbar("deals", "<x>", ["<x>", "b"]).includes("<x>"));
  const station = topbar("station", "harbor", ["harbor"], "", { collapsible: true, sticky: false });
  assert.match(station, /class="bar topnav collapsible nosticky"/);
  assert.match(station, /<button type="button" class="navtoggle" aria-expanded="false" aria-controls="mainnav">Menu<\/button>/);
  assert.ok(!topbar("deals", "harbor", ["harbor"]).includes("navtoggle"));
});

test("client share, privacy, sign-in files and the guided demo never load the top bar", () => {
  for (const file of ["client.html", "client.js", "privacy.html", "demo.html", "demo.js", "demo-core.js", "i18n-client.js"]) {
    const src = read(file);
    assert.ok(!/nav\.(js|css)|topbar|data-kritt-nav/.test(src), `${file} must not include the top bar`);
  }
  for (const file of ["client.html", "privacy.html"]) {
    assert.match(read(file), /href="\/s3\/s3\.css"/, `${file} is on System 03`);
    assert.match(read(file), /href="\/s3\/public\.css"/, file);
    assert.ok(!/styles\.css|app\.css/.test(read(file)), `${file} no longer loads the old styles`);
  }
});

test("every signed-in page loads nav.css", () => {
  for (const file of ["index.html", "live.html", "deals.html", "prep-studio.html"]) assert.match(read(file), /href="\/nav\.css"/, file);
  assert.match(read("app.js"), /from "\/nav\.js"/);
  assert.match(read("deals-util.js"), /from "\/nav\.js"/);
});

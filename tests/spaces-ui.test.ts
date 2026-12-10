// The spaces screens: the words, the brand choice rule the dialog offers, and the pages that carry the switcher. Pure string tests, no browser.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brandAllowed } from "../src/spaces-store.ts";
import { brandsFor, SPACES_TEXT, tr } from "../web/spaces-text.js";
import { topbar } from "../web/nav.js";
import { destination, groupsFor, labelFor, nextIndex, readSpace, resolveSelection, storeChoice, switcherHtml } from "../web/switcher-model.js";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const read = (name: string) => readFileSync(path.join(web, name), "utf8");

test("the dialog offers exactly the brands the server allows for a workspace", () => {
  for (const ws of ["harbor", "summit"] as const) {
    const offered = brandsFor(ws);
    for (const brand of ["harbor", "summit", "neutral"] as const) assert.equal(offered.includes(brand), brandAllowed(ws, brand), `${ws} / ${brand}`);
  }
});

test("English and Norwegian carry every key; any other language falls back to English", () => {
  assert.deepEqual(Object.keys(SPACES_TEXT.nb).sort(), Object.keys(SPACES_TEXT.en).sort());
  assert.equal(tr("allOf", { workspace: "Harbor" }, "en"), "All of Harbor");
  assert.equal(tr("allOf", { workspace: "Harbor" }, "nb"), "Alt i Harbor");
  assert.equal(tr("allOf", { workspace: "Harbor" }, "sv"), "All of Harbor", "no Swedish yet: English");
  assert.equal(tr("removeAsk", { name: "Ada" }, "en"), "Remove Ada from this space? They stay held to the space wall: with no space left they see nothing.");
  assert.equal(tr("nope-key"), "nope-key");
});

test("the New space dialog and the members page are keyboard reachable and use the shared tokens", () => {
  const menu = read("spaces-menu.js");
  assert.match(menu, /<dialog|createElement\("dialog"\)/);
  assert.match(menu, /showModal\(\)/, "a real modal: focus is trapped and Escape closes it");
  assert.match(read("switcher-model.js"), /role="menuitem"/);
  assert.match(menu, /aria-labelledby/);
  const page = read("spaces.js");
  assert.match(page, /<label>|aria-label/);
  assert.match(page, /type="email"/);
  const css = read("spaces.css");
  assert.match(css, /focus-visible/);
  assert.match(css, /@media \(max-width: 700px\)/, "phone width");
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css.replace(/rgb\(0 0 0[^)]*\)/g, "")), "colours come from the existing tokens, not new hex values");
});

test("the signed-in bar mounts the switcher, and the client share pages never load it", () => {
  assert.match(read("nav.js"), /spaces-menu\.js/);
  for (const file of ["client.html", "client.js", "privacy.html", "demo.html", "demo.js", "i18n-client.js"]) assert.ok(!/spaces-menu|spaces-text|spaces\.css/.test(read(file)), `${file} must not load the spaces switcher`);
});

// The one switcher. Fixtures: two workspaces, three spaces (one archived), and the people the server can describe.
const SPACES = [
  { id: "a1", name: "Nordics", workspace: "harbor", brand: "harbor", role: "owner", archived: false },
  { id: "a2", name: "Old pilot", workspace: "harbor", brand: "harbor", role: "owner", archived: true },
  { id: "g1", name: "Banks", workspace: "summit", brand: "summit", role: "owner", archived: false },
];
const ctx = { esc: (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!), brand: (b: string) => b, role: (r: string) => r, t: (k: string, v?: Record<string, string | number>) => tr(k, v, "en") };
const render = (crm: string[], spaces: typeof SPACES, owner: boolean, ws: string, space = "") => {
  const groups = groupsFor({ crm, spaces });
  return switcherHtml({ groups, sel: resolveSelection(groups, ws, space), owner, manage: owner || spaces.length > 0, ...ctx });
};
const items = (html: string) => [...html.matchAll(/data-ws-pick="([^"]*)" data-space-pick="([^"]*)"/g)].map((m) => `${m[1]}/${m[2]}`);
const groupLabels = (html: string) => [...html.matchAll(/class="sp-group"[^>]*>([^<]*)</g)].map((m) => m[1]);

test("owner: one group per workspace, each opening with All of <Workspace>, then its non-archived spaces, then New space and Manage spaces", () => {
  const html = render(["harbor", "summit"], SPACES, true, "harbor");
  assert.deepEqual(groupLabels(html), ["Harbor", "Summit"]);
  assert.deepEqual(items(html), ["harbor/", "harbor/a1", "summit/", "summit/g1"], "archived spaces and a cross-workspace All spaces entry never appear");
  assert.ok(!/All spaces|Old pilot/.test(html));
  assert.equal((html.match(/role="group" aria-labelledby/g) || []).length, 2, "groups carry a label");
  assert.match(html, /data-new-space>New space</);
  assert.match(html, /href="\/spaces">Manage spaces</);
  assert.equal((html.match(/aria-current="true"/g) || []).length, 1, "exactly one current item");
  assert.match(html, /data-ws-pick="harbor" data-space-pick="" aria-current="true"/);
  assert.match(html, /aria-haspopup="menu" aria-expanded="false" aria-controls="sp-menu"/);
});

test("partner of one workspace: one group and no trace of the other workspace, no New space", () => {
  const html = render(["summit"], SPACES.filter((s) => s.workspace === "summit").map((s) => ({ ...s, role: "associate" })), false, "summit");
  assert.deepEqual(groupLabels(html), ["Summit"]);
  assert.deepEqual(items(html), ["summit/", "summit/g1"]);
  assert.ok(!/Harbor|harbor|Nordics|New space/.test(html));
  assert.match(html, /Manage spaces/);
  const bare = render(["summit"], [], false, "summit");
  assert.deepEqual(items(bare), ["summit/"], "a partner with no space listed still has All of Summit");
  assert.ok(!/Manage spaces/.test(bare));
});

test("associate of one space: one group, All of the workspace and that space, no other workspace", () => {
  const html = render(["harbor"], [SPACES[0]].map((s) => ({ ...s, role: "associate" })), false, "harbor", "a1");
  assert.deepEqual(groupLabels(html), ["Harbor"]);
  assert.deepEqual(items(html), ["harbor/", "harbor/a1"]);
  assert.ok(!/Summit|New space/.test(html));
  assert.match(html, /data-space-pick="a1" aria-current="true"/);
  assert.match(html, /<span class="sp-cur">Nordics<\/span><span class="sp-sfx">Harbor<\/span>/, "a space shows its workspace as a muted suffix");
});

test("a held person with no space gets no menu and the not-added-yet screen", () => {
  assert.deepEqual(groupsFor({ crm: [], spaces: [] }), []);
  assert.deepEqual(resolveSelection([], "harbor", "a1"), { workspace: "", space: "" });
  assert.match(read("spaces-menu.js"), /if \(!groups\.length\) return;/, "no groups: nothing is mounted");
  assert.match(read("deals-util.js"), /tr\("notAddedYet"\)/);
  assert.ok(Object.keys(SPACES_TEXT.en).includes("notAddedYet"));
});

test("the button names the current selection", () => {
  const groups = groupsFor({ crm: ["harbor", "summit"], spaces: SPACES });
  assert.deepEqual(labelFor(groups, { workspace: "harbor", space: "" }), { name: "Harbor", suffix: "" });
  assert.deepEqual(labelFor(groups, { workspace: "summit", space: "g1" }), { name: "Banks", suffix: "Summit" });
  assert.deepEqual(resolveSelection(groups, "summit", "a1"), { workspace: "summit", space: "" }, "a space of another workspace is not kept");
  assert.deepEqual(resolveSelection(groups, "nope", ""), { workspace: "harbor", space: "" }, "an unreachable workspace falls back to the first");
});

test("a selection sets the workspace and the space together and is remembered the way the old controls did", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  storeChoice(storage, "summit", "g1");
  assert.equal(store.get("kritt.deals.ws"), "summit");
  assert.equal(store.get("kritt.space"), "g1");
  assert.equal(readSpace(storage, "", "summit"), "g1");
  assert.equal(readSpace(storage, "", "harbor"), "", "a remembered space does not leak into another workspace");
  assert.equal(readSpace(storage, "?ws=harbor&space=a1", "harbor"), "a1", "?space= in the address wins");
  storeChoice(storage, "harbor", "");
  assert.equal(store.get("kritt.deals.ws"), "harbor");
  assert.equal(store.has("kritt.space"), false, "All of <Workspace> clears the space");
});

test("where a pick goes: the board takes ws and space, workspace pages follow the workspace and ignore the space", () => {
  assert.equal(destination("/deals", "?ws=harbor", "summit", "g1"), "/deals?ws=summit&space=g1");
  assert.equal(destination("/deals", "?ws=harbor&space=a1&view=triage", "harbor", ""), "/deals?ws=harbor&view=triage", "the space parameter is dropped for All of, the view kept");
  for (const page of ["/sell", "/rota", "/mandate"]) {
    assert.equal(destination(page, "?ws=harbor", "summit", "g1"), `${page}?ws=summit`, page);
    assert.equal(destination(page, "?ws=summit", "summit", "g1"), `${page}?ws=summit`, "same workspace, space ignored: the page is not reloaded");
  }
  assert.equal(destination("/prep/xyz", "", "summit", "g1"), "/prep?ws=summit");
  assert.equal(destination("/rehearse/abc", "", "summit"), "/prep?ws=summit");
  for (const page of ["/case/harbor/42", "/live/harbor/9", "/spaces", "/", "/deals/"]) assert.match(destination(page, "?ws=harbor", "summit", "g1"), /^\/deals\?ws=summit&space=g1$/, page);
});

test("keyboard: arrows, Home and End wrap in the menu; Escape returns focus to the button", () => {
  assert.equal(nextIndex("ArrowDown", 2, 3), 0);
  assert.equal(nextIndex("ArrowDown", -1, 3), 0);
  assert.equal(nextIndex("ArrowUp", 0, 3), 2);
  assert.equal(nextIndex("Home", 2, 3), 0);
  assert.equal(nextIndex("End", 0, 3), 2);
  assert.equal(nextIndex("x", 0, 3), -1);
  assert.equal(nextIndex("ArrowDown", 0, 0), -1);
  const menu = read("spaces-menu.js");
  assert.match(menu, /e\.key === "Escape"[\s\S]*close\(true\)/);
  assert.match(menu, /btn\.focus\(\)/);
  assert.match(menu, /aria-expanded/);
  assert.match(read("spaces.css"), /\.sp-menu\[hidden\]/);
  assert.match(read("spaces.css"), /max-width: 700px/);
});

test("one control only: no toggle markup anywhere in web/, and every page that drew the toggle now draws the one bar", () => {
  const files = readdirSync(web, { recursive: true }).map(String).filter((f) => /\.(js|html|css)$/.test(f) && !f.startsWith("s3"));
  for (const f of files) {
    const src = read(f);
    assert.ok(!/wireWorkspace|class="ws"|aria-pressed="\$\{w ===|\.bar\.topnav \.ws\b/.test(src), `${f} still carries the old toggle`);
  }
  const html = topbar("deals", "harbor", ["harbor", "summit"]);
  assert.ok(!/<button[^>]*data-ws|aria-pressed|class="tag"/.test(html));
  for (const f of ["deals.js", "case.js", "live.js", "sell.js", "rota.js", "mandate.js", "spaces.js", "prep-studio.js", "app-core.js"]) assert.match(read(f), /topbar\(/, f);
  for (const f of ["sell.js", "mandate.js"]) assert.match(read(f), /kritt:switch/, `${f} asks before leaving unsaved changes`);
  assert.match(read("spaces.js"), /class="ph"/, "the spaces page has the same page header as the other pages");
  assert.ok(!/\.spaces-page h1/.test(read("spaces.css")), "no separate serif header");
});

test("partner menu with spaces: the partner's workspace spaces sit under All of <Workspace>, with role partner and no other workspace", () => {
  const mine = SPACES.filter((s) => s.workspace === "harbor").map((s) => ({ ...s, role: "partner" }));
  const html = render(["harbor"], mine, false, "harbor", "a1");
  assert.deepEqual(groupLabels(html), ["Harbor"]);
  assert.deepEqual(items(html), ["harbor/", "harbor/a1"], "archived spaces stay out");
  assert.ok(!/Summit|Banks|New space/.test(html));
  assert.match(html, /<span class="sp-role">partner<\/span>/);
  assert.equal(tr("rolePartner", {}, "nb"), "Partner");
  assert.match(html, /href="\/spaces">Manage spaces</);
});

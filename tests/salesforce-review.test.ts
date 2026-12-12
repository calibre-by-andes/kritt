// Exercise the account controls against a local, synthetic feed. No browser or Salesforce connection.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { wireSalesforce } = await import(new URL("../web/salesforce-review.js", import.meta.url).href);
const path = "/api/salesforce/proposals";
const linked = { linked: true, usable: true, writes_enabled: true };
const change = {
  id: "p-1", op: "opportunity", status: "pending", targetName: "Demo <b>account</b>", targetId: "006000000000001",
  before: { StageName: "Discovery", NextStep: null }, after: { StageName: "Review", NextStep: "<script>quoted</script>" },
  created_at: "2026-01-10T10:00:00Z",
};

class Element {
  children: (Element | string)[] = [];
  textContent = "";
  isConnected = true;
  hidden = true;
  disabled = false;
  style = {};
  onclick!: () => Promise<void> | void;
  constructor(readonly tag = "section") {}
  set innerHTML(_: string) { throw Error("Account values must be text"); }
  setAttribute() {}
  append(...nodes: (Element | string)[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: (Element | string)[]) { this.children = nodes; }
  get childElementCount() { return this.children.length; }
  get text(): string { return this.textContent + this.children.map(c => typeof c === "string" ? c : c.text).join(" "); }
  querySelectorAll(tag: string): Element[] {
    return this.children.flatMap(c => typeof c === "string" ? [] : [...(c.tag === tag ? [c] : []), ...c.querySelectorAll(tag)]);
  }
  button(label: string) { return this.querySelectorAll("button").find(b => b.text === label); }
}

test("Account opens the seller's Salesforce review panel", () => {
  const app = readFileSync(new URL("../web/app-account.js", import.meta.url), "utf8");
  assert.match(app, /wireSalesforce\(app\.querySelector\("#sfbox"\), api, mcp\?\.connector_url\)/);
  assert.match(app, /writeText\(mcp\.connector_url\)/, "the generic connector URL is unchanged");
  assert.doesNotMatch(app, /Kritt never writes to a CRM/);
});

test("only a linked, eligible seller with approved writes enabled gets a feed", async t => {
  let confirm = true;
  Object.assign(globalThis, { document: { createElement: (tag: string) => new Element(tag) }, location: { search: "" }, window: { confirm: () => confirm } });
  t.after(() => { for (const key of ["document", "location", "window"]) Reflect.deleteProperty(globalThis, key); });
  for (const status of [{ linked: true, usable: true }, { ...linked, writes_enabled: false }, { ...linked, usable: false }, { ...linked, linked: false, can_link: true }]) {
    const box = new Element();
    const calls: string[] = [];
    await wireSalesforce(box, async (url: string) => { calls.push(url); return status; }, "https://demo.example/mcp");
    assert.doesNotMatch(box.text, /Allow|kritt\.write|demo\.example/);
    assert.deepEqual(calls, ["/api/salesforce/status"]);
    if (!("writes_enabled" in status) || !status.writes_enabled) assert.match(box.text, /read-only/);
    assert.equal(box.button("Approve"), undefined);
  }
  const box = new Element();
  const configured = new Element();
  await wireSalesforce(configured, async (url: string) => url === path ? { proposals: [] } : linked, "https://demo.example/mcp");
  assert.equal(configured.querySelectorAll("code")[0].text, "https://demo.example/mcp");
  assert.match(configured.text, /kritt\.write.*Allow/);
  assert.match(configured.text, /reconnect Kritt in your assistant/);
  assert.ok(configured.button("Copy URL"));
  const writes: unknown[] = [];
  let state = "pending";
  let offline = false;
  await wireSalesforce(box, async (url: string, options?: unknown) => {
    if (url.endsWith("/status")) return linked;
    if (url === path) {
      if (offline) throw Error("Offline");
      return { proposals: [{ ...change, status: state, can_undo: state === "approved" }] };
    }
    writes.push([url, options]);
    if (url.endsWith("/approve")) state = "approved";
    if (url.endsWith("/undo")) {
      state = "undone";
      throw Error("Response lost");
    }
    if (url.endsWith("/reject")) state = "rejected";
    return {};
  });
  assert.doesNotMatch(box.text, /Allow|kritt\.write/, "no setup link when the server has no public URL");
  assert.match(box.text, /Demo <b>account<\/b>/);
  assert.match(box.text, /Discovery Review/);
  assert.match(box.text, /probability and forecast category.*Undo restores/i);
  assert.match(box.text, /No value <script>quoted<\/script>/);
  const approve = box.button("Approve")!;
  await Promise.all([approve.onclick(), approve.onclick()]);
  assert.equal(writes.length, 1);
  assert.equal(box.button("Approve"), undefined);
  await box.button("Undo")!.onclick();
  assert.match(box.text, /Undone/, "a lost response reloads the feed without repeating a write");
  assert.equal(box.button("Undo"), undefined);
  state = "pending";
  await box.button("Refresh proposals")!.onclick();
  await box.button("Reject")!.onclick();
  assert.match(box.text, /Rejected/);
  assert.deepEqual(writes, ["approve", "undo", "reject"].map(action => [path + "/p-1/" + action, { method: "POST", body: {} }]));
  state = "failed";
  await box.button("Refresh proposals")!.onclick();
  assert.match(box.text, /Check Salesforce/);
  assert.equal(box.button("Approve"), undefined);
  assert.equal(box.button("Undo"), undefined);
  offline = true;
  await box.button("Refresh proposals")!.onclick();
  assert.doesNotMatch(box.text, /Discovery/, "a failed read clears the old feed");
  offline = false;
  await box.button("Refresh proposals")!.onclick();
  confirm = false;
  await box.button("Disconnect Salesforce")!.onclick();
  assert.match(box.text, /Discovery/, "cancel keeps the proposal history");
  assert.equal(writes.length, 3);
  confirm = true;
  await box.button("Disconnect Salesforce")!.onclick();
  assert.doesNotMatch(box.text, /Discovery|Refresh proposals/);
});

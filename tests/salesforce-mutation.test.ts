// No network. Every REST exchange is recorded by this file's fixture.
import assert from "node:assert/strict";
import test from "node:test";
import { activityInput, taskInput, opportunityInput, prepare, apply, reverse, type Mutation, type SfRest } from "../src/salesforce-mutation.ts";
import { Fault } from "../src/salesforce-net.ts";

const account = "001" + "A".repeat(12);
const contact = "003" + "B".repeat(12);
const opp = "006" + "C".repeat(12);
const task = "00T" + "D".repeat(12);
const stamp = "2026-12-10T01:02:03.000+0000";
const later = "2026-12-10T02:02:03.000+0000";
const subject = "Check the pilot dates";
const logTask: Mutation = { op: "task", input: { target_id: contact, subject, due_date: "2027-03-01" } };
const change: Mutation = { op: "opportunity", input: { opportunity_id: opp, next_step: "Visit team", close_date: "2027-09-17", stage: "Proposal" } };
const newTask = { Subject: subject, Status: "Not Started", WhoId: contact, ActivityDate: "2027-03-01" };
const old = { NextStep: null, CloseDate: "2027-01-01", StageName: "Discovery" };
const next = { NextStep: "Visit team", CloseDate: "2027-09-17", StageName: "Proposal" };
const initialForecast = { Probability: 24, ForecastCategoryName: "Pipeline" };
const resetForecast = { Probability: 65, ForecastCategoryName: "Best Case" };
const entry = { Id: opp, Name: "Pilot", LastModifiedDate: stamp, ...old, ...initialForecast, Amount: 900 };
const person = { Id: contact, Name: "Buyer" };
const created = () => Response.json({ id: task, success: true, errors: [] }, { status: 201 });
const noContent = () => new Response(null, { status: 204 });
const forbidden = (status: number) => new Response("never surface this body", { status });
const failure = (code: string) => (err: unknown) => err instanceof Fault && err.code === code && err.message === code;
function fixture(...replies: (object | Error)[]) {
  const trace: Parameters<SfRest>[] = [];
  const rest: SfRest = async (...args) => {
    trace.push(args);
    const item = replies.shift();
    if (!item || item instanceof Error) throw item ?? new Error("unexpected request");
    return item instanceof Response ? item : Response.json(item);
  };
  return { rest, trace };
}

test("reject invalid dates, unsupported fields, invalid target types and paths before I/O", async () => {
  assert.equal(opportunityInput.safeParse({ opportunity_id: opp }).success, false);
  assert.equal(opportunityInput.safeParse({ opportunity_id: opp, close_date: "2026-02-29" }).success, false);
  assert.equal(activityInput.safeParse({ target_id: account, subject, kind: "invite" }).success, false);
  assert.equal(taskInput.safeParse({ target_id: contact, subject: "x".repeat(256) }).success, false);
  const { rest, trace } = fixture();
  for (const input of [
    { target_id: opp, subject }, { target_id: contact + "/../../User", subject },
    { target_id: contact, subject, OwnerId: account }, { target_id: account, subject: "   " },
  ]) await assert.rejects(prepare(rest, { op: "task", input }), failure("invalid_input"));
  assert.equal(trace.length, 0);
});

test("invisible format controls and agent-supplied forecast fields are rejected before I/O", async () => {
  const { rest, trace } = fixture();
  for (const ch of ["\u202E", "\u2066", "\u200b", "\ufeff"]) {
    assert.equal(taskInput.safeParse({ target_id: contact, subject: ch + subject }).success, false);
    assert.equal(activityInput.safeParse({ target_id: account, subject, kind: "call", description: "Notes" + ch }).success, false);
    for (const field of ["stage", "next_step"]) {
      assert.equal(opportunityInput.safeParse({ opportunity_id: opp, [field]: "Change" + ch + "me" }).success, false);
    }
  }
  for (const extra of [{ Probability: 85 }, { ForecastCategoryName: "Commit" }]) {
    await assert.rejects(prepare(rest, { op: "opportunity", input: { opportunity_id: opp, stage: "Proposal", ...extra } }), failure("invalid_input"));
  }
  assert.equal(trace.length, 0);
});

test("log calls, meetings and emails as completed Tasks on an account without sending anything", async () => {
  for (const kind of ["call", "meeting", "email"] as const) {
    const org = { Id: account + "AAA", Name: "North" };
    const { rest, trace } = fixture(org, org, created());
    const description = "First line\nSecond line";
    const p = await prepare(rest, { op: "activity", input: { kind, target_id: account, subject, date: "2026-12-10", description } });
    assert.deepEqual(trace, [["GET", "/sobjects/Account/" + account + "?fields=Id,Name"]]);
    assert.deepEqual(p.before, {});
    assert.equal(p.targetName, "North");
    assert.deepEqual(await apply(rest, p), { recordId: task });
    assert.deepEqual(trace[1], trace[0]);
    assert.deepEqual(trace[2], ["POST", "/sobjects/Task", {
      WhatId: account, Subject: subject, Status: "Completed", Type: kind[0].toUpperCase() + kind.slice(1), ActivityDate: "2026-12-10", Description: description,
    }]);
    assert.equal(trace.length, 3);
  }
});

test("a contact task uses WhoId and undo deletes only the unchanged Task returned by Salesforce", async () => {
  const row = { Id: task, CreatedDate: stamp, LastModifiedDate: stamp, ...newTask, WhoId: contact + "AAA" };
  const { rest, trace } = fixture(person, person, created(), row, noContent());
  const p = await prepare(rest, logTask);
  const result = await apply(rest, p);
  await reverse(rest, p, result);
  assert.deepEqual(trace.map(([method]) => method), ["GET", "GET", "POST", "GET", "DELETE"]);
  assert.equal(trace[0][1], "/sobjects/Contact/" + contact + "?fields=Id,Name");
  assert.deepEqual(trace[2], ["POST", "/sobjects/Task", newTask]);
  assert.equal(trace[3][1].split("?")[0], "/sobjects/Task/" + task);
  assert.deepEqual(trace[4], ["DELETE", "/sobjects/Task/" + task]);
});

test("stale names, field edits and later Task changes block mutation", async () => {
  const { rest, trace } = fixture(person, { ...person, Name: "Reassigned" });
  const p = await prepare(rest, logTask);
  await assert.rejects(apply(rest, p), failure("record_changed"));
  assert.equal(trace.length, 2);
  for (const edit of [{ Subject: "Rewritten" }, { LastModifiedDate: later }, { WhoId: account }]) {
    const undo = fixture({ Id: task, CreatedDate: stamp, LastModifiedDate: stamp, ...newTask, ...edit });
    await assert.rejects(reverse(undo.rest, p, { recordId: task }), failure("record_changed"));
    assert.equal(undo.trace.length, 1);
  }
});

test("stage approval lets Salesforce set the forecast, undo restores the seller's exact overrides", async () => {
  const updated = { ...entry, ...next, ...resetForecast, Amount: 1200, LastModifiedDate: later };
  const { rest, trace } = fixture(entry, entry, noContent(), updated, updated, noContent(), entry);
  const p = await prepare(rest, change);
  assert.deepEqual(p.before, old);
  assert.deepEqual(p.after, next);
  assert.equal(trace.length, 1);
  const result = await apply(rest, p);
  await reverse(rest, p, result);
  const path = "/sobjects/Opportunity/" + opp;
  assert.equal(trace[0][1], path + "?fields=Id,Name,LastModifiedDate,NextStep,CloseDate,StageName,Probability,ForecastCategoryName");
  assert.deepEqual(trace[2], ["PATCH", path, next, { "If-Unmodified-Since": "Thu, 10 Dec 2026 01:02:03 GMT" }]);
  assert.deepEqual(trace[5], ["PATCH", path, { ...old, ...initialForecast }, { "If-Unmodified-Since": "Thu, 10 Dec 2026 02:02:03 GMT" }]);
});

test("a forecast edit blocks both stage approval and undo", async () => {
  const updated = { ...entry, ...next, ...resetForecast };
  for (const edit of [{ Probability: 0 }, { ForecastCategoryName: "Commit" }]) {
    const { rest, trace } = fixture(entry, { ...entry, ...edit }, entry, noContent(), updated, { ...updated, ...edit });
    const p = await prepare(rest, change);
    await assert.rejects(apply(rest, p), failure("record_changed"));
    const result = await apply(rest, p);
    await assert.rejects(reverse(rest, p, result), failure("record_changed"));
    assert.equal(trace.filter(([method]) => method === "PATCH").length, 1);
  }
});

test("reject a missing forecast, and fail closed when the post-write forecast cannot be verified", async () => {
  for (const missing of [{ Probability: undefined }, { ForecastCategoryName: undefined }, { Probability: "5" }]) {
    await assert.rejects(prepare(fixture({ ...entry, ...missing }).rest, change), failure("upstream_invalid"));
  }
  const updated = { ...entry, ...next, ...resetForecast };
  const { rest, trace } = fixture(entry, entry, noContent(), forbidden(503));
  const p = await prepare(rest, change);
  await assert.rejects(apply(rest, p), failure("write_uncertain"));
  assert.equal(trace.filter(([method]) => method === "PATCH").length, 1);
  const undo = fixture(entry, noContent(), updated, updated, noContent(), { ...entry, Probability: 90 });
  await assert.rejects(reverse(undo.rest, p, await apply(undo.rest, p)), failure("write_uncertain"));
});

test("a single-field clear preserves whitespace and never writes an unrequested field", async () => {
  const row = { ...entry, NextStep: "  prior  " };
  const { rest, trace } = fixture(row, row, noContent(), entry, noContent());
  const p = await prepare(rest, { op: "opportunity", input: { opportunity_id: opp, next_step: null } });
  await reverse(rest, p, await apply(rest, p));
  assert.deepEqual(trace[2][2], { NextStep: null });
  assert.deepEqual(trace[4][2], { NextStep: "  prior  " });
});

test("drift before approval, concurrent edits during PATCH and later edits before undo are never overwritten", async () => {
  const edited = { ...entry, NextStep: "Something else" };
  const { rest, trace } = fixture(entry, edited, entry, forbidden(412), edited);
  const p = await prepare(rest, change);
  await assert.rejects(apply(rest, p), failure("record_changed"));
  await assert.rejects(apply(rest, p), failure("record_changed"));
  await assert.rejects(reverse(rest, p, { recordId: opp, forecast: resetForecast }), failure("record_changed"));
  assert.deepEqual(trace.map(([m]) => m), ["GET", "GET", "GET", "PATCH", "GET"]);
});

test("missing preimages, wrong identities and stored field injection fail closed", async () => {
  const { rest, trace } = fixture({ ...entry, NextStep: undefined }, { ...entry, Id: account }, entry, person);
  await assert.rejects(prepare(rest, change), failure("upstream_invalid"));
  await assert.rejects(prepare(rest, change), failure("upstream_invalid"));
  const p = await prepare(rest, change);
  await assert.rejects(apply(rest, { ...p, after: { ...next, Amount: "500" } }), failure("invalid_input"));
  await assert.rejects(reverse(rest, p, { recordId: task }), failure("invalid_input"));
  const t = await prepare(rest, logTask);
  await assert.rejects(apply(rest, { ...t, after: { ...t.after, OwnerId: account } }), failure("invalid_input"));
  await assert.rejects(reverse(rest, t, { recordId: opp }), failure("invalid_input"));
  assert.equal(trace.length, 4);
});

test("Salesforce refusal is distinct from an uncertain write. Never echo provider errors or retry a create", async () => {
  for (const [reply, code] of [
    [forbidden(403), "salesforce_denied"], [forbidden(400), "salesforce_rejected"], [forbidden(429), "salesforce_limit_low"],
    [new Error("sensitive connection details"), "write_uncertain"], [forbidden(503), "write_uncertain"],
    [Response.json({ success: true, id: opp }, { status: 201 }), "write_uncertain"], [forbidden(201), "write_uncertain"],
  ] as const) {
    const { rest, trace } = fixture(person, person, reply);
    const p = await prepare(rest, logTask);
    await assert.rejects(apply(rest, p), failure(code));
    assert.deepEqual(trace.map(([m]) => m), ["GET", "GET", "POST"]);
  }
});

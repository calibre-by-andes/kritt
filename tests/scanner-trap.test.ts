import "./legacy-seats.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { isScannerProbe } from "../src/scanner-trap.ts";

test("scanner probes are trapped", () => {
  for (const u of ["/.env", "/api/.env.local", "/.git/config", "/wp-login.php", "/index.php?x=1", "/wp-admin/", "/actuator/env", "/server-status", "/backup.sql", "/%2Eenv", "/cgi-bin/x"]) {
    assert.equal(isScannerProbe(u), true, u);
  }
});

test("real Kritt paths pass", () => {
  for (const u of ["/", "/deals", "/api/crm/harbor/deals", "/case/abc/live", "/s3/s3.css", "/app.js", "/.well-known/oauth-protected-resource", "/mcp", "/api/boards/x/deal", "/privacy.html"]) {
    assert.equal(isScannerProbe(u), false, u);
  }
});

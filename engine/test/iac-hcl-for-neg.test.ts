/**
 * HCL parser handles multiline `{ for ... }` comprehensions, negative numbers like `protocol = -1`,
 * and literal lists starting with `"for"` (same for Bicep arrays).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Budget } from "../src/iac/model.ts";
import { parseHcl } from "../src/iac/hcl.ts";
import { parseBicep } from "../src/iac/bicep.ts";
import { scanIacFiles } from "../src/iac/index.ts";

test("HCL multiline { for ... } does not drop the file", () => {
  const tf = [
    'resource "aws_s3_bucket_acl" "b" {',
    '  acl = "public-read"',
    "  tags = {",
    "    for k, v in var.m : k => v",
    "  }",
    "}",
  ].join("\n");
  const r = scanIacFiles([{ path: "a.tf", text: tf }]);
  assert.equal(r.notUnderstood.length, 0);
  assert.ok(r.findings.some((f) => f.rule === "XW-IAC-PUBLIC-STORAGE"));
});

test("HCL unquoted protocol = -1 triggers XW-IAC-OPEN-ADMIN-PORT", () => {
  const tf = [
    'resource "aws_security_group_rule" "open" {',
    '  type = "ingress"',
    "  from_port = 0",
    "  to_port = 0",
    "  protocol = -1",
    '  cidr_blocks = ["0.0.0.0/0"]',
    "}",
  ].join("\n");
  const r = scanIacFiles([{ path: "sg.tf", text: tf }]);
  assert.ok(r.findings.some((f) => f.rule === "XW-IAC-OPEN-ADMIN-PORT"));
});

test("literal arrays starting with 'for' parse as lists in HCL and Bicep", () => {
  const h = parseHcl('locals { items = ["for", "testing"] }', new Budget());
  const locals = h.k === "obj" ? h.entries.get("locals") : undefined;
  const items = locals?.k === "list" && locals.items[0]?.k === "obj" ? locals.items[0].entries.get("items") : undefined;
  assert.equal(items?.k, "list");

  const b = parseBicep("resource r 'Microsoft.Storage/storageAccounts@2023-01-01' = {\n  properties: {\n    items: ['for', 'val']\n  }\n}\n", new Budget());
  const props = b.resources[0]?.body.k === "obj" ? b.resources[0].body.entries.get("properties") : undefined;
  const bItems = props?.k === "obj" ? props.entries.get("items") : undefined;
  assert.equal(bItems?.k, "list");
});

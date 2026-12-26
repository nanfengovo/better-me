import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AnimatedMetric, TrustedRadioItem as PackageRadioItem } from "@better-me/ui";
import { AnimatedMetric as PackageMetric } from "@better-me/ui/animated-metric";
import { TrustedRadioItem as HostRadioItem } from "../src/components/agent-workspace/TrustedRadioItem";

test("trusted Radio host seam consumes the exact pinned independent package export", () => {
  assert.equal(HostRadioItem, PackageRadioItem, "host must not retain a separate Radio item implementation");
  const vendor = new URL("../../../vendor/better-me-ui/", import.meta.url);
  const provenance = JSON.parse(readFileSync(new URL("provenance.json", vendor), "utf8"));
  assert.equal(provenance.package, "@better-me/ui");
  assert.equal(provenance.version, "0.1.0-alpha.1");
  assert.equal(AnimatedMetric, PackageMetric);
  assert.equal(provenance.sourceCommit, "c37d95b6c58d93f5aa271194a5905bd2fbb707cf");
  assert.equal(provenance.sha256, "5f3762b46eede2a9dee2e90f917eb87c10f82c9ec1b808edc5adbdb2d18805d0");
  assert.equal(provenance.rollback.version,"0.1.0-alpha.0");
  assert.equal(provenance.rollback.sha256,"8eb22156dbe38cc424aa58f3e1ade637e1dd845b5e9990c0d6244af16d04a4d9");
  assert.equal(createHash("sha256").update(readFileSync(new URL(provenance.rollback.tarball,vendor))).digest("hex"),provenance.rollback.sha256);
  assert.equal(createHash("sha256").update(readFileSync(new URL(provenance.tarball, vendor))).digest("hex"), provenance.sha256);
});

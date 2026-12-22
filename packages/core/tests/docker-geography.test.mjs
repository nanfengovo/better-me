import assert from "node:assert/strict";
import test from "node:test";
import { assertDockerGeographyProvenance } from "../../../scripts/check-docker-geography.mjs";

const hash = "a".repeat(64), dots = "world-land-dots.geojson", renderer = "/assets/countries-v1.geojson";
function inputs() {
  return {
    geoManifest: { assets: [{ file: "countries.geojson", sha256: hash }] },
    dotManifest: { file: dots, sha256: hash },
    assetPaths: [renderer],
    publishedAssetHashes: new Map([[renderer, hash]]),
    publicGeographyHashes: new Map([[dots, hash]]),
  };
}
test("Docker verifies country renderer and legal-only land dots separately", () => {
  assert.doesNotThrow(() => assertDockerGeographyProvenance(inputs()));
  for (const hashed of [dots, "world-land-dots-v1.geojson"]) {
    const value = inputs();
    value.assetPaths.push(`/assets/${hashed}`);
    assert.throws(() => assertDockerGeographyProvenance(value), /must not be duplicated/);
  }
  for (const wrong of [undefined, "b".repeat(64)]) {
    const value = inputs();
    value.publicGeographyHashes.set(dots, wrong);
    assert.throws(() => assertDockerGeographyProvenance(value), /public land-dot file matches/);
  }
  const value = inputs();
  value.publishedAssetHashes.delete(renderer);
  assert.throws(() => assertDockerGeographyProvenance(value), /rendered map asset matches/);
});

import assert from "node:assert/strict";
import path from "node:path";

export function assertDockerGeographyProvenance({ geoManifest, dotManifest, assetPaths, publishedAssetHashes, publicGeographyHashes }) {
  // The dots are served as a legal/source asset, not a bundled renderer asset.
  assert.equal(dotManifest.file, "world-land-dots.geojson");
  assert.match(dotManifest.sha256, /^[a-f0-9]{64}$/);
  assert.equal(publicGeographyHashes.get(dotManifest.file), dotManifest.sha256, "The public land-dot file matches its manifest");
  assert.ok(!assetPaths.some(file => /^\/assets\/world-land-dots(?:-[^/]+)?\.geojson$/.test(file)), "Land dots must not be duplicated under /assets/");
  for (const asset of geoManifest.assets) {
    assert.ok(assetPaths.some(file => file.startsWith(`/assets/${path.parse(asset.file).name}-`) && file.endsWith(".geojson") && publishedAssetHashes.get(file) === asset.sha256),
      `The rendered map asset matches its published provenance: ${asset.file}`);
  }
}

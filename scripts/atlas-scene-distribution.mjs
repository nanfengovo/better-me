import assert from "node:assert/strict";

const models = [
  "PingAn", "KK100", "SpringBamboo", "CivicCenter", "ShanghaiTower", "WorldFinancialCenter",
  "JinMao", "OrientalPearl", "EmpireState", "Canopy", "PlaneTree", "StreetLamp", "Bench",
].map(name => name + ".glb");
const textures = ["district-heights", "sky-daylight", "sky-evening", "roof-services", "branch", "landmark-gallery", "orbital-surface", "orbital-atmosphere", "orbital-east", "orbital-atlantic"];
const workerFields = ["solidVertices", "shadowVertices", "aoVertices", "postMessage"];

function wholeContainer(bytes, name) {
  if (bytes.length < 20) return false;
  const tag = offset => bytes.toString("latin1", offset, offset + 4);
  if (name.endsWith(".glb")) {
    // Our standalone meshes must include the glTF JSON and its complete binary chunk.
    if (tag(0) !== "glTF" || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length || tag(16) !== "JSON") return false;
    const binary = 20 + bytes.readUInt32LE(12);
    return binary % 4 === 0 && binary + 8 < bytes.length && tag(binary + 4) === "BIN\0"
      && binary + 8 + bytes.readUInt32LE(binary) === bytes.length;
  }
  if (tag(0) !== "RIFF" || tag(8) !== "WEBP" || bytes.readUInt32LE(4) + 8 !== bytes.length) return false;
  let offset = 12, image = false;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32LE(offset + 4);
    if (length && (tag(offset) === "VP8 " || tag(offset) === "VP8L")) image = true;
    offset += 8 + length + (length % 2);
  }
  return image && offset === bytes.length;
}

// Read the syntax tree without evaluating application code. A quote in a
// minified regexp is not a string delimiter, and a template substitution
// can contain an actual dynamic import or URL expression.
function inspect(ts, path, source) {
  const hasModels = source.includes(".glb");
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, hasModels, ts.ScriptKind.JS);
  // TypeScript recovers partial trees from truncated modules. Browsers reject
  // the whole chunk, including well-formed references before the error.
  const error = file.parseDiagnostics[0];
  if (error) {
    const { line, character } = file.getLineAndCharacterOfPosition(error.start ?? 0);
    assert.fail(`Invalid JavaScript in ${path}:${line + 1}:${character + 1} — ${ts.flattenDiagnosticMessageText(error.messageText, " ")}`);
  }
  const deps = [], workers = [], images = [], modelsInTables = [];
  const variables = new Map(), imports = new Map(), exports = new Map(), protocol = new Set();
  // Vite can split these bindings into ESM modules or wrap the complete
  // worker in a function. Resolve table references in their own scope first.
  const scopes = new WeakMap([[file, variables]]);
  const localUses = [];
  const literal = node => node && ts.isStringLiteralLike(node) ? node.text : undefined;
  const constructor = (node, name) => node && ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;
  function dependency(spec) {
    if (spec && /^(?:\.{1,2}\/|\/)/.test(spec) && /\.m?js$/.test(spec)) deps.push(spec);
  }
  function binding(node) {
    if (!node) return;
    // With a relative Vite base the value is "" + new URL(spec, base).href.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && literal(node.left) === "") {
      node = node.right;
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === "href") node = node.expression;
    if (!constructor(node, "URL")) {
      const url = literal(node);
      return url ? { url } : undefined;
    }
    const [asset, origin] = node.arguments ?? [];
    const base = origin?.getText(file);
    if (base !== "import.meta.url" && base !== "self.location.href") return;
    const url = literal(asset);
    return url ? { url, base } : undefined;
  }
  function modelTable(node, base) {
    if (!node || !ts.isElementAccessExpression(node)) return;
    const key = node.argumentExpression;
    if (!ts.isTemplateExpression(key) || key.head.text !== "./landmarks/" ||
        key.templateSpans.length !== 1 || key.templateSpans[0].literal.text !== ".glb") return;
    let table = node.expression;
    if (ts.isCallExpression(table) && table.expression.getText(file) === "Object.assign") table = table.arguments[0];
    if (!table || !ts.isObjectLiteralExpression(table)) return;
    for (const entry of table.properties) {
      if (!ts.isPropertyAssignment(entry)) continue;
      const name = /^\.\/landmarks\/([\w-]+\.glb)$/.exec(literal(entry.name) ?? "")?.[1];
      if (!name || !models.includes(name)) continue;
      const value = entry.initializer;
      const variable = ts.isIdentifier(value) ? value.text : undefined;
      const model = { name, url: literal(value), variable, base };
      if (variable) localUses.push({ model, value });
      modelsInTables.push(model);
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const module = literal(node.moduleSpecifier);
      dependency(module);
      const importing = ts.isImportDeclaration(node);
      const clause = importing ? node.importClause?.namedBindings : node.exportClause;
      for (const item of clause?.elements ?? []) {
        const name = item.propertyName?.text ?? item.name.text;
        (importing ? imports : exports).set(item.name.text, { name, module });
      }
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      dependency(literal(node.arguments[0]));
    } else if (hasModels && ts.isVariableStatement(node)) {
      const block = node.declarationList.flags & ts.NodeFlags.BlockScoped;
      const scope = ts.findAncestor(node, n => ts.isSourceFile(n) || ts.isFunctionLike(n) || (block && ts.isBlock(n)));
      if (!scopes.has(scope)) scopes.set(scope, new Map());
      const exported = scope === file && node.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword);
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        if (exported) exports.set(name, { name });
        const value = binding(decl.initializer);
        scopes.get(scope).set(name, value?.url.endsWith(".glb") ? value : undefined);
      }
    } else if (ts.isNewExpression(node)) {
      const [asset, origin] = node.arguments ?? [];
      if (constructor(node, "Worker") && constructor(asset, "URL") && asset.arguments?.[1]?.getText(file) === "import.meta.url") {
        const target = binding(asset.arguments[0]);
        if (target && /\.m?js$/.test(target.url)) workers.push(target.url);
      } else if (constructor(node, "URL")) {
        const base = origin?.getText(file);
        if (base === "import.meta.url" || base === "self.location.href") {
          const url = literal(asset);
          if (url?.endsWith(".webp") && base === "import.meta.url") images.push(url);
          modelTable(asset, base);
        }
      }
    } else if (ts.isPropertyAccessExpression(node) && workerFields.includes(node.name.text)) {
      protocol.add(node.name.text);
    } else if (ts.isObjectBindingPattern(node)) {
      for (const item of node.elements) {
        const field = item.propertyName?.text ?? item.name.text;
        if (workerFields.includes(field)) protocol.add(field);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  for (const { model, value } of localUses) {
    const scope = ts.findAncestor(value, node => scopes.get(node)?.has(model.variable));
    if (!scope || scope === file) continue;
    const local = scopes.get(scope).get(model.variable);
    assert.ok(local, "Unresolved local model binding: " + model.name);
    model.url = local.url;
    model.base = local.base ?? model.base;
  }
  return { deps, workers, images, variables, imports, exports, modelsInTables, protocol: [...protocol] };
}

function htmlEntryPoints(html) {
  const tags = html.replace(/<!--[\s\S]*?-->/g, "").match(/<script\b[^>]*>/gi) ?? [];
  const attr = (tag, key) => new RegExp("\\s" + key + "\\s*=\\s*([\"'])(.*?)\\1", "i").exec(tag)?.[2];
  return tags.filter(tag => attr(tag, "type") === "module")
    .map(tag => attr(tag, "src")).filter(src => src && !/^(?:[\w+.-]+:|\/\/)/.test(src));
}

export async function checkSceneDistribution(html, readOutput, readSource) {
  const { default: ts } = await import("typescript");
  const entries = htmlEntryPoints(html);
  const first = entries.find(src => /^(?:.*\/)?assets\//.test(src));
  assert.ok(first, "Missing local renderer module entry in index.html");
  const prefix = /^(.*\/)?assets\//.exec(first)[1] ?? "./";
  const mount = new URL(prefix, "https://atlas.invalid/nested/renderer/");
  const modules = new Map();

  function resolveFile(spec, owner) {
    const url = new URL(spec, new URL(owner, mount));
    const key = decodeURIComponent(url.pathname.slice(mount.pathname.length));
    assert.ok(url.origin === mount.origin && url.pathname.startsWith(mount.pathname)
      && key && !/[\\:\0]/.test(key) && !key.split("/").some(part => !part || part === "." || part === ".."),
    "Atlas asset resolves outside the distribution: " + spec);
    return key;
  }
  async function reachable(roots) {
    const seen = new Set();
    const queue = [...roots];
    while (queue.length) {
      const file = queue.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      if (!modules.has(file)) modules.set(file, inspect(ts, file, (await readOutput(file)).toString("utf8")));
      for (const dep of modules.get(file).deps) queue.push(resolveFile(dep, file));
    }
    return seen;
  }
  function resolveBinding(file, name, exported = false, seen = new Set()) {
    const node = modules.get(file);
    const key = JSON.stringify([file, name, exported]);
    if (!node || seen.has(key)) return;
    seen.add(key);
    if (!exported && node.variables.has(name)) {
      const binding = node.variables.get(name);
      return binding && { ...binding, file };
    }
    const ref = (exported ? node.exports : node.imports).get(name);
    if (!ref) return;
    if (ref.module) return resolveBinding(resolveFile(ref.module, file), ref.name, true, seen);
    return resolveBinding(file, ref.name, false, seen);
  }
  async function checkBytes(file, name) {
    const [built, source] = await Promise.all([readOutput(file), readSource(name)]);
    assert.ok(built.equals(source), "Changed Atlas asset: " + name + " at " + file);
    assert.ok(wholeContainer(built, name), "Incomplete Atlas asset container: " + name);
  }

  const renderer = await reachable(entries.map(spec => resolveFile(spec, "index.html")));
  const candidates = new Set(), images = new Set();
  for (const file of renderer) {
    const node = modules.get(file);
    for (const worker of node.workers) candidates.add(resolveFile(worker, file));
    for (const spec of node.images) {
      const leaf = spec.split("/").at(-1);
      const stem = textures.find(name => leaf === name + ".webp" || leaf.startsWith(name + "-"));
      if (!stem) continue;
      await checkBytes(resolveFile(spec, file), stem + ".webp");
      images.add(stem);
    }
  }
  for (const name of textures) assert.ok(images.has(name), "Renderer does not reference " + name + ".webp");

  const buildingWorkers = [];
  for (const worker of candidates) {
    const graph = await reachable([worker]);
    const protocol = new Set([...graph].flatMap(file => modules.get(file).protocol));
    if (protocol.size !== workerFields.length) continue;
    const verified = new Set();
    for (const file of graph) {
      for (const item of modules.get(file).modelsInTables) {
        const value = item.url ? { url: item.url } : resolveBinding(file, item.variable);
        assert.ok(value, "Unresolved Vite model binding: " + item.name);
        // The binding's explicit base takes precedence over the final URL around the table lookup.
        const base = value.base ?? item.base;
        const owner = base === "self.location.href" ? worker : (value.base ? value.file : file);
        await checkBytes(resolveFile(value.url, owner), item.name);
        verified.add(item.name);
      }
    }
    for (const name of models) assert.ok(verified.has(name), "Building worker has no dynamic URL for " + name);
    buildingWorkers.push(worker);
  }
  assert.ok(buildingWorkers.length, "Renderer does not start the architectural worker");
  return { buildingWorkers, models: models.length, textures: images.size };
}

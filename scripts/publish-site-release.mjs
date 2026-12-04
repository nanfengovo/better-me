import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const SOURCE_REPO = 'nanfengovo/better-me';
const SITE_REPO = 'nanfengovo/better-me-site';
const MAX_SINGLE_FILE_BYTES = 95 * 1024 * 1024;
const WARN_TOTAL_BYTES = 500 * 1024 * 1024;
const SECRET_PATTERN = /\b(sk-(?:proj-)?[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{32,}|ghp_[0-9A-Za-z]{30,})\b/;

function parseArgs(argv) {
  const opts = {
    tag: '',
    skipInstallers: false,
    skipApp: false,
    dryRun: false,
    siteDir: path.resolve(rootDir, '../better-me-site'),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tag' && argv[i + 1]) {
      opts.tag = argv[++i];
    } else if (arg === '--skip-installers') {
      opts.skipInstallers = true;
    } else if (arg === '--skip-app') {
      opts.skipApp = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--site-dir' && argv[i + 1]) {
      opts.siteDir = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown or incomplete flag: ${arg}`);
    }
  }
  return opts;
}

function run(cmd, args, options = {}) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    ...options,
  });
}

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function verifyAppDirectory(dir) {
  const files = walkFiles(dir);
  let totalBytes = 0;
  for (const file of files) {
    const stat = fs.statSync(file);
    totalBytes += stat.size;
    if (stat.size > MAX_SINGLE_FILE_BYTES) {
      throw new Error(
        `File exceeds 95 MB GitHub limit (${(stat.size / 1048576).toFixed(2)} MB): ${file}`
      );
    }
    if (/\.(js|mjs|css|html|json|txt|svg)$/i.test(file) && stat.size < 20 * 1024 * 1024) {
      const content = fs.readFileSync(file, 'utf8');
      const match = content.match(SECRET_PATTERN);
      if (match) {
        throw new Error(`Potential secret leaked in ${file}: ${match[0].slice(0, 8)}...`);
      }
    }
  }
  const totalMb = totalBytes / 1048576;
  console.log(`Static preview verified: ${files.length} files, ${totalMb.toFixed(2)} MB total`);
  if (totalBytes > WARN_TOTAL_BYTES) {
    console.warn(`WARNING: Static preview directory exceeds 500 MB (${totalMb.toFixed(2)} MB)`);
  }
}

async function syncInstallers(tag, opts) {
  console.log(`\n=== Syncing installers for ${tag} (${SOURCE_REPO} -> ${SITE_REPO}) ===`);
  const rawMeta = run(
    'gh',
    ['release', 'view', tag, '-R', SOURCE_REPO, '--json', 'tagName,name,body,publishedAt,assets'],
    { capture: true }
  );
  const meta = JSON.parse(rawMeta);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'betterme-release-'));

  try {
    const patterns = [
      '*.dmg',
      '*.exe',
      '*.AppImage',
      'SHA256SUMS-darwin-*',
      'SHA256SUMS-win32-*',
      'SHA256SUMS-linux-*',
    ];
    const dlArgs = ['release', 'download', tag, '-R', SOURCE_REPO, '-D', tmpDir];
    for (const p of patterns) {
      dlArgs.push('-p', p);
    }

    if (opts.dryRun) {
      console.log(`[dry-run] Would run: gh ${dlArgs.join(' ')}`);
      return;
    }

    run('gh', dlArgs);
    const files = fs
      .readdirSync(tmpDir)
      .filter((f) => !f.endsWith('.zip') && !f.includes('docker'))
      .map((f) => path.join(tmpDir, f));

    if (files.length === 0) {
      throw new Error(`No desktop installer assets found in ${SOURCE_REPO}@${tag}`);
    }

    const notesFile = path.join(tmpDir, 'release-notes.md');
    fs.writeFileSync(notesFile, meta.body || `BetterMe ${tag}`);

    const existsCheck = spawnSync('gh', ['release', 'view', tag, '-R', SITE_REPO], {
      encoding: 'utf8',
    });

    if (existsCheck.status === 0) {
      run('gh', ['release', 'upload', tag, '-R', SITE_REPO, '--clobber', ...files]);
      run('gh', [
        'release',
        'edit',
        tag,
        '-R',
        SITE_REPO,
        '--title',
        meta.name || tag,
        '--notes-file',
        notesFile,
      ]);
    } else {
      run('gh', [
        'release',
        'create',
        tag,
        '-R',
        SITE_REPO,
        '--title',
        meta.name || tag,
        '--notes-file',
        notesFile,
        '--latest',
        ...files,
      ]);
    }

    // Write release-fallback.json using public browser_download_urls from site repo
    const siteMetaRaw = run(
      'gh',
      ['release', 'view', tag, '-R', SITE_REPO, '--json', 'tagName,name,publishedAt,url,assets'],
      { capture: true }
    );
    const siteMeta = JSON.parse(siteMetaRaw);
    const fallback = {
      tag: siteMeta.tagName,
      name: siteMeta.name || siteMeta.tagName,
      publishedAt: siteMeta.publishedAt,
      htmlUrl: siteMeta.url,
      assets: (siteMeta.assets || []).map((a) => ({
        name: a.name,
        size: a.size,
        url: a.url,
      })),
    };
    const fallbackPath = path.join(opts.siteDir, 'src/data/release-fallback.json');
    fs.mkdirSync(path.dirname(fallbackPath), { recursive: true });
    fs.writeFileSync(fallbackPath, `${JSON.stringify(fallback, null, 2)}\n`);
    console.log(`Updated ${fallbackPath} (${fallback.assets.length} assets)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function syncStaticAppPreview(opts) {
  console.log('\n=== Building & syncing static web preview (/better-me-site/app/) ===');
  if (opts.dryRun) {
    console.log('[dry-run] Would build @better-me/web with VITE_STATIC_PREVIEW=true --base=/better-me-site/app/');
    return;
  }

  run(
    'pnpm',
    ['--filter', '@better-me/web', 'exec', 'vite', 'build', '--base=/better-me-site/app/'],
    {
      cwd: rootDir,
      env: { ...process.env, VITE_STATIC_PREVIEW: 'true' },
    }
  );

  const webDist = path.join(rootDir, 'apps/web/dist');
  run('node', ['scripts/check-atlas-distribution.mjs', webDist], { cwd: rootDir });

  const targetAppDir = path.join(opts.siteDir, 'public/app');
  fs.rmSync(targetAppDir, { recursive: true, force: true });
  fs.mkdirSync(targetAppDir, { recursive: true });
  fs.cpSync(webDist, targetAppDir, { recursive: true });

  verifyAppDirectory(targetAppDir);
}

function commitAndPushSite(tag, opts) {
  if (opts.dryRun) {
    console.log('[dry-run] Would commit and push changes in site repo');
    return;
  }
  run('git', ['add', '-A'], { cwd: opts.siteDir });
  const diffRes = spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: opts.siteDir });
  if (diffRes.status === 0) {
    console.log('No git changes in site repo to commit.');
    return;
  }
  run('git', ['commit', '-m', `chore: sync BetterMe ${tag} preview`], { cwd: opts.siteDir });
  run('git', ['push', 'origin', 'main'], { cwd: opts.siteDir });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.siteDir)) {
    throw new Error(`Site directory not found: ${opts.siteDir}`);
  }

  let tag = opts.tag;
  if (!tag) {
    tag = run('gh', ['release', 'view', '-R', SOURCE_REPO, '--json', 'tagName', '-q', '.tagName'], {
      capture: true,
    }).trim();
  }
  if (!tag) throw new Error('Could not resolve latest release tag from source repository.');
  console.log(`Target release tag: ${tag}`);

  if (!opts.skipInstallers) {
    await syncInstallers(tag, opts);
  }
  if (!opts.skipApp) {
    syncStaticAppPreview(opts);
  }
  commitAndPushSite(tag, opts);
  console.log('\nDone.');
}

main().catch((err) => {
  console.error('publish-site-release failed:', err);
  process.exit(1);
});

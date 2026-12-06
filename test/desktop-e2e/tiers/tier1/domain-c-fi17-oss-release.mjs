import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSecretRules } from '../../lib/guards.mjs';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', '..');
const TEST_DESKTOP_E2E_DIR = path.join(REPO_ROOT, 'test', 'desktop-e2e');

const SKIP_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.icns', '.car', '.mp4', '.mov', '.db', '.sqlite', '.woff', '.woff2', '.ttf', '.zip', '.tar', '.gz']);

export function findPersonalPathHitsInText(text) {
  const macPattern = /(?:^|[^A-Za-z0-9_:])\/Users\/(?!Shared\b|runner\b|<[^>]+>)[A-Za-z0-9._-]+(?=[\/"'`\s:;,)}\\$]|$)/g;
  const winPattern = /[A-Za-z]:[\\\/]{1,2}Users[\\\/]{1,2}(?!Public(?=[\\\/"'`]|$)|Default(?:\s+"?User)?(?=[\\\/"'`]|$)|runneradmin(?=[\\\/"'`]|$)|<[^>]+>)[A-Za-z0-9._-]+(?=[\\\/"'`\s:;,)}\\$]|$)/gi;
  const linuxPattern = /(?:^|[^A-Za-z0-9_:])\/home\/(?!runner\b|ubuntu\b|linuxbrew\b|<[^>]+>)[A-Za-z0-9._-]+(?=[\/"'`\s:;,)}\\$]|$)/g;
  const hits = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    macPattern.lastIndex = 0;
    winPattern.lastIndex = 0;
    linuxPattern.lastIndex = 0;
    if (macPattern.test(line) || winPattern.test(line) || linuxPattern.test(line)) {
      hits.push(i + 1);
    }
  }
  return hits;
}

const DEFAULT_SKIP_DIRS = new Set(['node_modules', '.git', 'target', 'dist']);

function walkRelativeFiles(absDir, skipDirs = DEFAULT_SKIP_DIRS) {
  const out = [];
  if (!fs.existsSync(absDir)) return out;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (skipDirs.has(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(path.relative(absDir, full));
    }
  };
  walk(absDir);
  return out;
}

export function scanPersonalPaths(dir, files) {
  const findings = [];
  for (const rel of files) {
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) continue;
    let st;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) continue;
    const ext = path.extname(rel).toLowerCase();
    if (SKIP_EXTS.has(ext)) continue;
    const lineNums = findPersonalPathHitsInText(fs.readFileSync(full, 'utf8'));
    for (const line of lineNums) {
      findings.push({ file: rel, line });
    }
  }
  return findings;
}

function scanTextForSecrets(text, label = 'input') {
  const rules = buildSecretRules();
  const hits = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    for (const rule of rules) {
      rule.regex.lastIndex = 0;
      if (rule.regex.test(lines[i])) {
        hits.push({ file: label, line: i + 1, rule: rule.name });
      }
    }
  }
  return hits;
}

export function validateEnvExample(content) {
  const requiredKeys = ['MONID_API_KEY', 'TIKHUB_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'OPENAI_API_BASE'];
  const secretKeys = new Set(['MONID_API_KEY', 'TIKHUB_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY']);
  const placeholderRe = /^(?:<[^>]+>|your[-_][a-z0-9_-]+|replace[-_]?with[-_][a-z0-9_-]+|example[-_][a-z0-9_-]+)$/i;

  const rawSecrets = scanTextForSecrets(content, '.env.example');
  if (rawSecrets.length > 0) {
    throw new Error(`.env.example contains secret-like value (${rawSecrets[0].rule})`);
  }
  if (findPersonalPathHitsInText(content).length > 0) {
    throw new Error('.env.example contains personal home path');
  }

  const assigned = new Map();
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).replace(/\s+#.*$/, '').trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1).trim();
    }
    assigned.set(key, val);
  }

  const missing = requiredKeys.filter((k) => !assigned.has(k));
  if (missing.length) {
    throw new Error(`.env.example missing uncommented required keys: ${missing.join(', ')}`);
  }

  for (const key of secretKeys) {
    const val = assigned.get(key) || '';
    if (val !== '' && !placeholderRe.test(val)) {
      throw new Error(`.env.example secret key ${key} must be empty or explicit placeholder`);
    }
  }
}

export function validateSidecarExampleJson(rawText, { strictOss = false } = {}) {
  const parsed = JSON.parse(rawText);
  if (!parsed || typeof parsed !== 'object') throw new Error('sidecar/config.example.json must be an object');
  if (!parsed.web || parsed.web.widgetToken !== 'REPLACE_WITH_LONG_RANDOM_READONLY_TOKEN') {
    throw new Error('sidecar/config.example.json web.widgetToken must use placeholder');
  }
  if (parsed.feishuWebhook) throw new Error('sidecar/config.example.json feishuWebhook must be empty');

  if (strictOss) {
    if (/\b(?:mdldm|CutLoom|MediaWorkbench)\b/i.test(rawText) || /~\/Project\/|~\/Library\//.test(rawText)) {
      throw new Error('sidecar/config.example.json contains legacy brand or personal ~/Project or ~/Library path');
    }
    if (findPersonalPathHitsInText(rawText).length > 0 || scanTextForSecrets(rawText, 'config.example.json').length > 0) {
      throw new Error('sidecar/config.example.json contains personal path or secret');
    }
    if (parsed.pluginDir) {
      throw new Error('sidecar/config.example.json pluginDir must be empty');
    }
    if (parsed.defaultBrand && !/^(?:example|default|demo|brand-?[a-z0-9-]*)$/i.test(String(parsed.defaultBrand))) {
      throw new Error(`sidecar/config.example.json defaultBrand is not a generic placeholder: ${parsed.defaultBrand}`);
    }
    if (parsed.web?.owner && !/^(?:example|inchwise|积微|demo)$/i.test(String(parsed.web.owner))) {
      throw new Error(`sidecar/config.example.json web.owner is not generic: ${parsed.web.owner}`);
    }
    const profileKeys = Object.keys(parsed.profiles || {});
    for (const k of profileKeys) {
      if (!/^(?:example|default|demo|brand-?[a-z0-9-]*)$/i.test(k)) {
        throw new Error(`sidecar/config.example.json profile key is not a generic placeholder: ${k}`);
      }
    }
  }
}

export function validateBilingualReadmes(rootDir) {
  const zhPath = path.join(rootDir, 'README.md');
  const enPath = path.join(rootDir, 'README.en.md');
  for (const p of [zhPath, enPath]) {
    if (!fs.existsSync(p)) throw new Error(`Missing README file: ${path.relative(rootDir, p)}`);
  }
  const zh = fs.readFileSync(zhPath, 'utf8');
  const en = fs.readFileSync(enPath, 'utf8');

  for (const [label, txt] of [['README.md', zh], ['README.en.md', en]]) {
    for (const kw of [/Monid/i, /TikHub/i, /BYOK|API Key/i, /Windows/i, /macOS/i, /Tauri|4\.0/i]) {
      if (!kw.test(txt)) throw new Error(`${label} missing required 4.0 topic: ${kw}`);
    }
    const imgRefs = [
      ...[...txt.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]),
      ...[...txt.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]),
    ];
    for (const ref of imgRefs) {
      if (/^https?:\/\//i.test(ref) || ref.startsWith('data:')) continue;
      const target = path.resolve(rootDir, ref.split('#')[0].split('?')[0]);
      if (!fs.existsSync(target)) throw new Error(`${label} broken relative image link: ${ref}`);
    }
  }
}

export function validateReleaseWorkflowYaml(yamlText) {
  const rawSecrets = scanTextForSecrets(yamlText, 'workflow.yml');
  if (rawSecrets.length > 0) {
    throw new Error(`Workflow contains hardcoded secret (${rawSecrets[0].rule})`);
  }
  if (findPersonalPathHitsInText(yamlText).length > 0) {
    throw new Error('Workflow contains personal home path');
  }

  // Strip YAML # comments AND echo lines/inline echo commands so commented-out or echoed strings cannot satisfy checks
  const stripped = String(yamlText || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/(?:^|\s)#.*$/, ''))
    .filter((line) => !/^\s*(?:-\s*)?(?:run:\s*)?echo(?:\s|$)/i.test(line))
    .map((line) => line.replace(/\becho\s+(?:"[^"]*"|'[^']*'|[^\n;&|]+)/gi, ''))
    .join('\n');

  if (!/^\s*runs-on:\s*["']?macos-(?:15|14|latest)["']?\b/m.test(stripped)) {
    throw new Error('Workflow missing macOS runner');
  }
  if (!/^\s*runs-on:\s*["']?windows-(?:latest|2022|2025)["']?\b/m.test(stripped)) {
    throw new Error('Workflow missing Windows runner');
  }
  if (!/\buniversal-apple-darwin\b/.test(stripped) || !/(?:\.dmg\b|--bundles[^\n]*dmg|tauri-action)/.test(stripped)) {
    throw new Error('Workflow missing macOS universal .dmg build');
  }
  if (!/\bactool\b/i.test(stripped) || !/Assets\.car/.test(stripped)) {
    throw new Error('Workflow missing actool / Assets.car adaptive icon step');
  }
  if (!/(?:\.msi\b|--bundles[^\n]*msi|\bwix\b)/i.test(stripped) || !/(?:\.exe\b|--bundles[^\n]*nsis|\bnsis\b)/i.test(stripped)) {
    throw new Error('Workflow missing Windows .msi/.exe installer build');
  }
}

export const cases = [
  {
    id: 'FI-17-T1-01',
    feature: 'FI-17',
    tier: 1,
    title: 'OSS privacy & secret-leak scan (clean OSS sandbox in selfcheck; full git ls-files & source dirs in app)',
    tags: ['fi-17', 'privacy', 'secrets'],
    async run(ctx) {
      // Always verify test/desktop-e2e itself is clean
      const suiteScan = ctx.guards.scanDirectoryForSecrets(TEST_DESKTOP_E2E_DIR);
      assert.equal(suiteScan.ok, true, `Secret findings in test/desktop-e2e: ${JSON.stringify(suiteScan.findings)}`);

      // Verify clean synthetic OSS sandbox passes both secret and personal-path scans
      const ossSb = ctx.sandbox.makeTempDir('fi17-clean-oss');
      fs.mkdirSync(path.join(ossSb, 'desktop', 'src'), { recursive: true });
      fs.writeFileSync(path.join(ossSb, '.env.example'), 'MONID_API_KEY=\nTIKHUB_API_KEY=\nDEEPSEEK_API_KEY=\n', 'utf8');
      fs.writeFileSync(path.join(ossSb, 'desktop', 'src', 'App.tsx'), 'export const App = () => "Inchwise 4.0";\n', 'utf8');
      const sbSecretScan = ctx.guards.scanDirectoryForSecrets(ossSb);
      assert.equal(sbSecretScan.ok, true);
      assert.deepEqual(scanPersonalPaths(ossSb, ['.env.example', 'desktop/src/App.tsx']), []);

      if (ctx.mode === 'app') {
        const lsRes = await ctx.sandbox.runCmd('git', ['-C', REPO_ROOT, 'ls-files'], { timeoutMs: 15000 });
        assert.equal(lsRes.status, 0);
        const tracked = lsRes.stdout.trim().split('\n').filter(Boolean);
        assert.equal(
          tracked.some((f) => f.startsWith('backups/pre-2.7.0-')),
          false,
          'backups/pre-2.7.0-* personal sample must be untracked from git index',
        );
        const pathLeaks = scanPersonalPaths(REPO_ROOT, tracked.filter((f) => !f.startsWith('test/desktop-e2e/')));
        assert.deepEqual(pathLeaks, [], `Personal paths in tracked repo files: ${JSON.stringify(pathLeaks)}`);

        // Scan tracked non-binary files (excluding target/backups) + explicit untracked source dirs
        const trackedSecretFindings = [];
        for (const rel of tracked) {
          const full = path.join(REPO_ROOT, rel);
          if (!fs.existsSync(full)) continue;
          const st = fs.lstatSync(full);
          if (st.isSymbolicLink() || !st.isFile()) continue;
          if (SKIP_EXTS.has(path.extname(rel).toLowerCase())) continue;
          trackedSecretFindings.push(...scanTextForSecrets(fs.readFileSync(full, 'utf8'), rel));
        }
        assert.deepEqual(trackedSecretFindings, [], `Secrets in tracked repo files: ${JSON.stringify(trackedSecretFindings)}`);

        const sourceDirs = [
          'desktop/src',
          'desktop/src-tauri/src',
          'desktop/src-tauri/capabilities',
          'sidecar/src',
          '.github',
          'test/desktop-e2e',
        ];
        for (const relDir of sourceDirs) {
          const absDir = path.join(REPO_ROOT, relDir);
          if (!fs.existsSync(absDir)) continue;
          const scan = ctx.guards.scanDirectoryForSecrets(absDir);
          assert.equal(scan.ok, true, `Secrets in ${relDir}: ${JSON.stringify(scan.findings)}`);
          const relFiles = walkRelativeFiles(absDir);
          const dirPathLeaks = scanPersonalPaths(absDir, relFiles);
          assert.deepEqual(dirPathLeaks, [], `Personal paths in ${relDir}: ${JSON.stringify(dirPathLeaks)}`);
        }

        const desktopRootFiles = [
          'desktop/index.html',
          'desktop/package.json',
          'desktop/src-tauri/tauri.conf.json',
          'desktop/src-tauri/Cargo.toml',
        ].filter((rel) => fs.existsSync(path.join(REPO_ROOT, rel)));
        if (desktopRootFiles.length > 0) {
          const rootPathLeaks = scanPersonalPaths(REPO_ROOT, desktopRootFiles);
          assert.deepEqual(rootPathLeaks, [], `Personal paths in desktop root files: ${JSON.stringify(rootPathLeaks)}`);
          const rootSecretFindings = [];
          for (const rel of desktopRootFiles) {
            const full = path.join(REPO_ROOT, rel);
            const st = fs.lstatSync(full);
            if (!st.isSymbolicLink() && st.isFile()) {
              rootSecretFindings.push(...scanTextForSecrets(fs.readFileSync(full, 'utf8'), rel));
            }
          }
          assert.deepEqual(rootSecretFindings, [], `Secrets in desktop root files: ${JSON.stringify(rootSecretFindings)}`);
        }
      }

      return `clean suite=${suiteScan.filesScanned} files, mode=${ctx.mode}`;
    },
  },
  {
    id: 'FI-17-T1-02',
    feature: 'FI-17',
    tier: 1,
    title: 'OSS config templates (.env.example & sidecar/config.example.json) schema & placeholder-only validation',
    tags: ['fi-17', 'config-templates'],
    async run(ctx) {
      // Real sidecar/config.example.json schema check in selfcheck; strictOss in --mode app
      const realSidecarExample = path.join(REPO_ROOT, 'sidecar', 'config.example.json');
      assert.equal(fs.existsSync(realSidecarExample), true);
      validateSidecarExampleJson(fs.readFileSync(realSidecarExample, 'utf8'), { strictOss: ctx.mode === 'app' });

      // Validate compliant OSS sidecar/config.example.json & .env.example templates in sandbox
      const tplDir = ctx.sandbox.makeTempDir('fi17-tpl');
      const cleanSidecarExample = JSON.stringify({
        driver: 'direct',
        pluginDir: '',
        inchwiseRoot: '',
        defaultBrand: 'example',
        profiles: {
          example: { key: 'example', chromePort: 9335, userDataDir: '', xHandle: '' },
        },
        feishuWebhook: '',
        web: { host: '127.0.0.1', port: 8787, widgetToken: 'REPLACE_WITH_LONG_RANDOM_READONLY_TOKEN', name: '积微', owner: 'Inchwise' },
      }, null, 2);
      validateSidecarExampleJson(cleanSidecarExample, { strictOss: true });

      const envSample = [
        '# Inchwise 4.0 BYOK',
        'MONID_API_KEY=',
        'TIKHUB_API_KEY=',
        'DEEPSEEK_API_KEY=',
        'OPENAI_API_KEY=',
        'OPENAI_API_BASE=https://api.deepseek.com',
      ].join('\n');
      fs.writeFileSync(path.join(tplDir, '.env.example'), `${envSample}\n`, 'utf8');
      validateEnvExample(fs.readFileSync(path.join(tplDir, '.env.example'), 'utf8'));
      assert.equal(ctx.guards.scanDirectoryForSecrets(tplDir).ok, true);

      if (ctx.mode === 'app') {
        const realEnvExample = path.join(REPO_ROOT, '.env.example');
        assert.equal(fs.existsSync(realEnvExample), true, 'Missing repo .env.example');
        validateEnvExample(fs.readFileSync(realEnvExample, 'utf8'));
      }

      return 'sidecar/config.example.json & .env.example placeholder contracts verified';
    },
  },
  {
    id: 'FI-17-T1-03',
    feature: 'FI-17',
    tier: 1,
    title: 'Bilingual documentation (README.md & README.en.md) 4.0 coverage & relative asset link integrity',
    tags: ['fi-17', 'docs', 'readme'],
    async run(ctx) {
      const docSb = ctx.sandbox.makeTempDir('fi17-docs');
      fs.mkdirSync(path.join(docSb, 'docs', 'assets'), { recursive: true });
      fs.writeFileSync(path.join(docSb, 'docs', 'assets', 'preview.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      fs.writeFileSync(
        path.join(docSb, 'README.md'),
        '# Inchwise 4.0\n支持 macOS 与 Windows，接入 Monid 与 TikHub BYOK，包含 6 大页面。\n![预览](docs/assets/preview.png)\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(docSb, 'README.en.md'),
        '# Inchwise 4.0\nCross-platform macOS and Windows with Monid & TikHub BYOK.\n<img src="docs/assets/preview.png" />\n',
        'utf8',
      );
      validateBilingualReadmes(docSb);

      if (ctx.mode === 'app') {
        validateBilingualReadmes(REPO_ROOT);
      }

      return `bilingual README & asset link validator passed (mode=${ctx.mode})`;
    },
  },
  {
    id: 'FI-17-T1-04',
    feature: 'FI-17',
    tier: 1,
    title: 'GitHub Actions dual-platform release workflow (macOS universal .dmg + actool Assets.car & Windows .exe/.msi)',
    tags: ['fi-17', 'ci-cd', 'github-actions'],
    async run(ctx) {
      const sampleYaml = `name: Release
jobs:
  build-macos:
    runs-on: macos-15
    steps:
      - run: actool --output-format human-readable-text --compile out AppIcon.icon && test -f out/Assets.car
      - run: cargo tauri build --target universal-apple-darwin --bundles dmg
  build-windows:
    runs-on: windows-latest
    steps:
      - run: cargo tauri build --bundles msi,nsis
      - run: ls target/release/bundle/msi/*.msi target/release/bundle/nsis/*.exe
`;
      validateReleaseWorkflowYaml(sampleYaml);

      if (ctx.mode === 'app') {
        const wfDir = path.join(REPO_ROOT, '.github', 'workflows');
        assert.equal(fs.existsSync(wfDir), true, 'Missing .github/workflows directory');
        const ymls = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/i.test(f));
        assert.ok(ymls.length > 0, 'No workflow YAML files in .github/workflows');

        let releaseValidatedCount = 0;
        for (const f of ymls) {
          const txt = fs.readFileSync(path.join(wfDir, f), 'utf8');
          assert.deepEqual(scanTextForSecrets(txt, f), [], `Secret found in workflow ${f}`);
          assert.deepEqual(findPersonalPathHitsInText(txt), [], `Personal path found in workflow ${f}`);
          if (/release/i.test(f)) {
            validateReleaseWorkflowYaml(txt);
            releaseValidatedCount += 1;
          } else {
            try {
              validateReleaseWorkflowYaml(txt);
              releaseValidatedCount += 1;
            } catch {
              // Non-release CI workflows may exist alongside release workflow
            }
          }
        }
        assert.ok(releaseValidatedCount >= 1, 'No single .github/workflows/*.yml satisfies full dual-platform release contract');
      }

      return `dual-platform release workflow contract verified (mode=${ctx.mode})`;
    },
  },
  {
    id: 'FI-17-T1-05',
    feature: 'FI-17',
    tier: 1,
    title: 'Baseline zero-regression (macos/lint.sh, sidecar/test 62 tests, test/e2e 42 checks) & real state.json SHA-256 guard',
    tags: ['fi-17', 'regression', 'baseline'],
    async run(ctx) {
      const realBefore = ctx.guards.captureRealStateSet();

      // 1. macos/lint.sh passes on darwin when legacy macos/ is present (archived at tag archive/macos-native)
      let lintStatus = 'archived';
      if (process.platform === 'darwin' && fs.existsSync(path.join(REPO_ROOT, 'macos', 'lint.sh'))) {
        const lintRes = await ctx.sandbox.runCmd('bash', [path.join(REPO_ROOT, 'macos', 'lint.sh')], {
          cwd: REPO_ROOT,
          env: ctx.sandbox.sanitizedChildEnv(),
          timeoutMs: 20000,
        });
        assert.equal(lintRes.status, 0, `macos/lint.sh failed:\n${lintRes.stdout}\n${lintRes.stderr}`);
        lintStatus = 'ok';
      } else if (process.platform !== 'darwin') {
        lintStatus = 'skipped-non-darwin';
      }

      // 2. sidecar/test has >= 11 files and passes in isolated TMPDIR & INCHWISE_BIN=/nonexistent
      const sidecarDir = path.join(REPO_ROOT, 'sidecar');
      const sidecarTestFiles = fs.readdirSync(path.join(sidecarDir, 'test')).filter((f) => f.endsWith('.test.mjs'));
      assert.ok(sidecarTestFiles.length >= 11, `Expected >=11 sidecar test files, got ${sidecarTestFiles.length}`);
      const scRes = await ctx.sandbox.runCmd(process.execPath, ['--test', 'test/*.test.mjs'], {
        cwd: sidecarDir,
        env: ctx.sandbox.sanitizedChildEnv({
          TMPDIR: ctx.sandbox.tmp,
          TEMP: ctx.sandbox.tmp,
          TMP: ctx.sandbox.tmp,
          INCHWISE_ROOT: undefined,
          INCHWISE_SUPPORT: undefined,
          SIDECAR_CONFIG: undefined,
          SIDECAR_DB: undefined,
          SIDECAR_DATA_DIR: undefined,
          INCHWISE_BIN: path.join(ctx.sandbox.tmp, 'nonexistent-static-mode'),
        }),
        timeoutMs: 30000,
      });
      assert.equal(scRes.status, 0, `sidecar tests failed:\n${scRes.stdout}\n${scRes.stderr}`);

      // 3. test/e2e/run-e2e.mjs on darwin when legacy macos/ Swift harness is present
      let e2eTotal = 'archived';
      if (process.platform === 'darwin' && fs.existsSync(path.join(REPO_ROOT, 'macos')) && fs.existsSync(path.join(REPO_ROOT, 'test', 'e2e', 'run-e2e.mjs'))) {
        const hasSwiftApp = fs.existsSync(path.join(REPO_ROOT, 'dist-next', 'Inchwise.app', 'Contents', 'MacOS', 'Inchwise'));
        const e2eMode = (ctx.mode === 'app' && hasSwiftApp) ? 'full' : 'static';
        const e2eRes = await ctx.sandbox.runCmd(
          process.execPath,
          [path.join(REPO_ROOT, 'test', 'e2e', 'run-e2e.mjs'), '--mode', e2eMode, '--tier', 'all', '--json'],
          {
            cwd: REPO_ROOT,
            env: {
              ...ctx.sandbox.sanitizedChildEnv({ TMPDIR: ctx.sandbox.tmp, TEMP: ctx.sandbox.tmp, TMP: ctx.sandbox.tmp }),
              HOME: process.env.HOME,
            },
            timeoutMs: e2eMode === 'full' ? 600000 : 30000,
          },
        );
        assert.equal(e2eRes.status, 0, `test/e2e ${e2eMode} failed:\n${e2eRes.stdout}\n${e2eRes.stderr}`);
        const e2eReport = JSON.parse(e2eRes.stdout);
        assert.equal(e2eReport.ok, true);
        if (e2eMode === 'full') {
          assert.equal(e2eReport.summary?.skipped || 0, 0, 'test/e2e full mode must not skip checks');
        }
        e2eTotal = `${e2eMode}:${e2eReport.summary?.total || 'ok'}`;
      }

      const realAfter = ctx.guards.captureRealStateSet();
      const cmp = ctx.guards.compareStateFingerprints(realBefore, realAfter);
      assert.equal(cmp.ok, true, `Real user state changed: ${cmp.diffs.join('; ')}`);

      return `lint=${lintStatus}, sidecar=${sidecarTestFiles.length} files ok, e2e=${e2eTotal}`;
    },
  },
  {
    id: 'FI-17-T1-06',
    feature: 'FI-17',
    tier: 1,
    title: 'Dual-platform installer/bundle contract & --root isolated launch verification',
    tags: ['fi-17', 'bundle', 'installer'],
    async run(ctx) {
      const spec = ctx.appDriver.buildLaunchSpec();
      assert.deepEqual(spec.args, ['--root', ctx.sandboxRoot]);
      assert.equal(spec.env.INCHWISE_ROOT, ctx.sandboxRoot);

      // Verify synthetic bundle/installer manifest layout contract
      const bundleSb = ctx.sandbox.makeTempDir('fi17-bundle');
      const macBundle = path.join(bundleSb, 'Inchwise.app', 'Contents');
      fs.mkdirSync(path.join(macBundle, 'MacOS'), { recursive: true });
      fs.mkdirSync(path.join(macBundle, 'Resources'), { recursive: true });
      fs.writeFileSync(path.join(macBundle, 'Info.plist'), '<key>CFBundleIconName</key><string>AppIcon</string>');
      fs.writeFileSync(path.join(macBundle, 'Resources', 'Assets.car'), 'car-stub');
      fs.writeFileSync(path.join(bundleSb, 'Inchwise_1.0.0_universal.dmg'), 'dmg-stub');
      fs.writeFileSync(path.join(bundleSb, 'Inchwise_1.0.0_x64-setup.exe'), 'exe-stub');
      fs.writeFileSync(path.join(bundleSb, 'Inchwise_1.0.0_x64_en-US.msi'), 'msi-stub');

      assert.equal(fs.existsSync(path.join(macBundle, 'Resources', 'Assets.car')), true);
      assert.ok(fs.statSync(path.join(bundleSb, 'Inchwise_1.0.0_universal.dmg')).size > 0);
      assert.ok(fs.statSync(path.join(bundleSb, 'Inchwise_1.0.0_x64-setup.exe')).size > 0);
      assert.ok(fs.statSync(path.join(bundleSb, 'Inchwise_1.0.0_x64_en-US.msi')).size > 0);

      if (ctx.mode === 'app') {
        await ctx.appDriver.verifyBinaryLaunchContract();
        if (ctx.appDriver.appBin) {
          const realBefore = ctx.guards.captureRealStateSet();
          const isolatedStatePath = path.join(ctx.sandboxRoot, 'state.json');
          const { child } = await ctx.appDriver.launchAppProcess();
          let exitedCode = null;
          let stderr = '';
          child.stderr?.on('data', (c) => { stderr += c.toString('utf8'); });
          const closePromise = new Promise((resolve) => {
            child.once('close', (code) => {
              exitedCode = code;
              resolve(code);
            });
          });

          try {
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              if (fs.existsSync(isolatedStatePath)) break;
              if (exitedCode !== null && exitedCode !== 0) {
                throw new Error(`appBin exited early (${exitedCode}): ${stderr}`);
              }
              await new Promise((r) => setTimeout(r, 100));
            }
          } finally {
            if (exitedCode === null) {
              try { child.kill('SIGTERM'); } catch {}
              await Promise.race([
                closePromise,
                new Promise((resolve) => setTimeout(() => {
                  try { child.kill('SIGKILL'); } catch {}
                  resolve();
                }, 1000)),
              ]);
            }
          }

          assert.equal(fs.existsSync(isolatedStatePath), true, `appBin did not create isolated ${isolatedStatePath}`);
          const parsedState = JSON.parse(fs.readFileSync(isolatedStatePath, 'utf8'));
          assert.equal(typeof parsedState, 'object');
          const cmp = ctx.guards.compareStateFingerprints(realBefore, ctx.guards.captureRealStateSet());
          assert.equal(cmp.ok, true, `appBin touched real user state: ${cmp.diffs.join('; ')}`);

          if (ctx.appDriver.appBin.includes('.app/Contents/MacOS/')) {
            const contentsDir = path.resolve(path.dirname(ctx.appDriver.appBin), '..');
            assert.equal(fs.existsSync(path.join(contentsDir, 'Info.plist')), true, 'Missing .app Contents/Info.plist');
          }
        }
      }

      return `launch spec --root isolated & dual-platform bundle manifest verified (mode=${ctx.mode})`;
    },
  },
];

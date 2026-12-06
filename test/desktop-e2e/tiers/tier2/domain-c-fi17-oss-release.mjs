import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSandbox } from '../../lib/sandbox.mjs';
import {
  scanPersonalPaths,
  validateBilingualReadmes,
  validateEnvExample,
  validateReleaseWorkflowYaml,
  validateSidecarExampleJson,
} from '../tier1/domain-c-fi17-oss-release.mjs';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', '..');

function listFilesRelative(rootDir, skipDirs = new Set(['node_modules', 'target', 'dist', '.git'])) {
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(path.relative(rootDir, full));
    }
  };
  walk(rootDir);
  return out;
}

// Frozen cross-platform compatibility constants explicitly protected by macos/ARCHITECTURE.md & macos/lint.sh.
// Matched strictly by normalized file path + exact line format (never whole-file/directory allowlisting).
const FROZEN_RUST_COMPAT_ALLOWLIST = new Map([
  [
    'src-tauri/src/credentials/keychain.rs',
    /^\s*const\s+SERVICE_NAME:\s*&str\s*=\s*"local\.cutloom\.native\.integrations";\s*$/,
  ],
  [
    'src-tauri/src/sidecar/cli.rs',
    /^\s*"schemaVersion":\s*"cutloom-(?:accounts|widget)\.v1",?\s*$/,
  ],
  [
    'src-tauri/src/sidecar/mod.rs',
    /^(?:\s*for\s+env_key\s+in\s+\["INCHWISE_SIDECAR_DIR",\s*"CUTLOOM_SIDECAR_DIR"\]\s*\{\s*|\s*\|\|\s*obj\.contains_key\("cutloomBin"\)\s*|\s*obj\.remove\("cutloomBin"\);\s*|\s*if\s+let\s+Some\(old_root\)\s*=\s*obj\.remove\("cutloomRoot"\)\s*\{\s*|\s*\|\|\s*upper\.starts_with\("CUTLOOM_"\)\s*|\s*let\s+text\s*=\s*if\s+reason\s*==\s*"ambiguous_cutloom_account"\s*\{\s*)$/,
  ],
  [
    'src-tauri/src/commands/environment.rs',
    /^\s*for\s+env_key\s+in\s+\["INCHWISE_SIDECAR_DIR",\s*"CUTLOOM_SIDECAR_DIR"\]\s*\{\s*$/,
  ],
  [
    'src-tauri/src/gateway/budget.rs',
    /^(?:\s*\/\/\s*Check for legacy sibling `CutLoomBudget` conflict when running against the standard support dir\.\s*|\s*let\s+legacy_path\s*=\s*parent\.join\("CutLoomBudget"\);\s*)$/,
  ],
]);

export function scanDesktopSourceForLeaks(desktopRoot) {
  const findings = [];
  const srcFiles = [
    ...listFilesRelative(path.join(desktopRoot, 'src')).map((f) => path.join('src', f)),
    ...(['index.html', 'src-tauri/tauri.conf.json'].filter((f) => fs.existsSync(path.join(desktopRoot, f)))),
  ];
  const rustFiles = listFilesRelative(path.join(desktopRoot, 'src-tauri', 'src')).map((f) => path.join('src-tauri', 'src', f));

  const pathHits = scanPersonalPaths(desktopRoot, [...srcFiles, ...rustFiles]);
  for (const h of pathHits) findings.push({ ...h, rule: 'personal-home-path' });

  for (const rel of srcFiles) {
    const normRel = rel.replace(/\\/g, '/');
    const lines = fs.readFileSync(path.join(desktopRoot, rel), 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (/(?:cutloom|mdldm|mediaworkbench)/i.test(lines[i])) {
        findings.push({ file: normRel, line: i + 1, rule: 'unapproved-legacy-brand' });
      }
    }
  }

  // In Rust core, M0 legitimately references MediaWorkbench in root-isolation guards & media-workbench/core protocol
  const rustAllowLineRe = /join\(["']MediaWorkbench["']\)|media-workbench\/core|Legacy\s+MediaWorkbench|ATK_A\d/;
  for (const rel of rustFiles) {
    const normRel = rel.replace(/\\/g, '/');
    const frozenCompatRe = FROZEN_RUST_COMPAT_ALLOWLIST.get(normRel);
    const lines = fs.readFileSync(path.join(desktopRoot, rel), 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/(?:cutloom|mdldm)/i.test(line)) {
        if (frozenCompatRe && frozenCompatRe.test(line)) {
          continue;
        }
        findings.push({ file: normRel, line: i + 1, rule: 'unapproved-legacy-brand' });
      } else if (/MediaWorkbench/i.test(line) && !rustAllowLineRe.test(line)) {
        findings.push({ file: normRel, line: i + 1, rule: 'unapproved-mediaworkbench-ref' });
      }
    }
  }
  return findings;
}

export const cases = [
  {
    id: 'FI-17-T2-01',
    feature: 'FI-17',
    tier: 2,
    title: 'Negative secret injection (Monid live prefix, sk-proj, AKIA, ghp_, real key-path) caught by scanner',
    tags: ['fi-17', 'security', 'negative-injection'],
    async run(ctx) {
      const probeDir = ctx.sandbox.makeTempDir('fi17-sec-neg');
      const liveMonid = `${['monid', 'live', ''].join('_')}TestMockToken9988`;
      const skProj = ['sk-', 'proj-', 'SyntheticKeyValue12345678'].join('');
      const awsKey = ['AK', 'IA', 'IOSFODNN7EXAMPLE'].join('');
      const ghPat = ['gh', 'p_', '1234567890abcdef1234567890abcdef1234'].join('');
      const realKeyPath = ['', 'home', 'dev', '.config', 'inchwise-dev', 'monid_api_key'].join('/');

      fs.writeFileSync(
        path.join(probeDir, 'secrets.txt'),
        [liveMonid, skProj, awsKey, ghPat, realKeyPath].join('\n'),
        'utf8',
      );

      const scan = ctx.guards.scanDirectoryForSecrets(probeDir);
      assert.equal(scan.ok, false, 'Secret scanner must fail on injected secrets');
      const rules = new Set(scan.findings.map((f) => f.rule));
      for (const expectedRule of ['monid-live-prefix', 'openai-or-deepseek-key', 'aws-access-key', 'github-pat', 'real-monid-key-path']) {
        assert.ok(rules.has(expectedRule), `Missing expected rule detection: ${expectedRule}`);
      }
      // Verify masked findings never expose raw token
      const serialized = JSON.stringify(scan.findings);
      assert.equal(serialized.includes(liveMonid), false);
      assert.equal(serialized.includes(skProj), false);

      return `caught all ${rules.size} injected secret rules with masked output`;
    },
  },
  {
    id: 'FI-17-T2-02',
    feature: 'FI-17',
    tier: 2,
    title: 'Negative injection: tracked backups/pre-2.7.0-* sample & cross-OS personal path leak gate',
    tags: ['fi-17', 'privacy', 'backups'],
    async run(ctx) {
      const leakSb = ctx.sandbox.makeTempDir('fi17-backup-leak');
      const backupDir = path.join(leakSb, 'backups', 'pre-2.7.0-20261111-1829');
      fs.mkdirSync(backupDir, { recursive: true });
      const backupRel = 'backups/pre-2.7.0-20261111-1829/state.json';
      fs.writeFileSync(
        path.join(backupDir, 'state.json'),
        JSON.stringify({ url: 'https://www.tiktok.com/@sample/video/1', localPath: ['/Users', 'devuser', 'Movies', 'a.mp4'].join('/') }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(leakSb, 'multi-os-leaks.txt'),
        [
          `HOME="${['', 'Users', 'alice'].join('/')}"`,
          `WIN_FWD="${['C:', 'Users', 'bob', 'Desktop'].join('/')}"`,
          `WIN_BACK="${['C:', 'Users', 'bob', 'AppData'].join('\\')}"`,
          `WIN_JSON="${['C:', 'Users', 'bob', 'AppData'].join('\\\\')}"`,
          `LINUX="${['', 'home', 'alice', 'key'].join('/')}"`,
        ].join('\n'),
        'utf8',
      );

      const detectBackupOrPersonalPath = (rootDir, relFiles) => {
        const hits = [];
        for (const rel of relFiles) {
          if (rel.startsWith('backups/pre-2.7.0-')) {
            hits.push({ file: rel, reason: 'tracked-personal-backup' });
          }
        }
        for (const pHit of scanPersonalPaths(rootDir, relFiles)) {
          hits.push({ file: pHit.file, line: pHit.line, reason: 'personal-home-path' });
        }
        return hits;
      };

      const hits = detectBackupOrPersonalPath(leakSb, [backupRel, 'multi-os-leaks.txt']);
      assert.ok(hits.some((h) => h.reason === 'tracked-personal-backup'));
      assert.equal(hits.filter((h) => h.reason === 'personal-home-path').length, 6);

      if (ctx.mode === 'app') {
        const lsBackups = await ctx.sandbox.runCmd('git', ['-C', REPO_ROOT, 'ls-files', 'backups'], { timeoutMs: 10000 });
        assert.equal(lsBackups.status, 0);
        assert.equal(lsBackups.stdout.trim(), '', `Tracked personal backups remain in git: ${lsBackups.stdout}`);
      }

      return 'backup sample & cross-OS personal path leak detector verified';
    },
  },
  {
    id: 'FI-17-T2-03',
    feature: 'FI-17',
    tier: 2,
    title: 'Negative injection: adversarial .env.example, sidecar/config.example.json, broken README & commented CI YAML',
    tags: ['fi-17', 'docs', 'templates', 'boundary'],
    async run(ctx) {
      const badDir = ctx.sandbox.makeTempDir('fi17-bad-tpl');

      // 1. Adversarial .env.example inputs rejected by validateEnvExample
      const commentedEnv = [
        '# MONID_API_KEY=',
        '# TIKHUB_API_KEY=',
        '# DEEPSEEK_API_KEY=',
        '# OPENAI_API_KEY=',
        '# OPENAI_API_BASE=https://api.deepseek.com',
      ].join('\n');
      assert.throws(() => validateEnvExample(commentedEnv), /missing uncommented required keys/);

      const leakedValuesEnv = [
        'MONID_API_KEY=prod_secret_999',
        'TIKHUB_API_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
        'DEEPSEEK_API_KEY=ds_real_token_123456',
        'OPENAI_API_KEY=sk-short18chars12345',
        'OPENAI_API_BASE=https://api.deepseek.com',
      ].join('\n');
      assert.throws(() => validateEnvExample(leakedValuesEnv), /secret-like value|empty or explicit placeholder/);

      const livePrefixEnv = `MONID_API_KEY=${['monid', 'live', ''].join('_')}bad123\nTIKHUB_API_KEY=\nDEEPSEEK_API_KEY=\nOPENAI_API_KEY=\nOPENAI_API_BASE=https://api.deepseek.com\n`;
      fs.writeFileSync(path.join(badDir, '.env.example'), livePrefixEnv, 'utf8');
      assert.equal(ctx.guards.scanDirectoryForSecrets(badDir).ok, false);
      assert.throws(() => validateEnvExample(livePrefixEnv), /secret-like value/);

      // 2. Malformed / uncleaned sidecar/config.example.json rejected by validateSidecarExampleJson
      assert.throws(
        () => validateSidecarExampleJson(JSON.stringify({ web: { widgetToken: 'short-unsafe-token' } })),
        /placeholder/,
      );
      assert.throws(
        () => validateSidecarExampleJson(JSON.stringify({
          pluginDir: '~/Project/mdldm-maitian-publisher',
          feishuWebhook: '',
          web: { widgetToken: 'REPLACE_WITH_LONG_RANDOM_READONLY_TOKEN' },
        }), { strictOss: true }),
        /legacy brand|personal/,
      );

      // 3. Broken README relative image link rejected by validateBilingualReadmes
      const badDocDir = ctx.sandbox.makeTempDir('fi17-bad-docs');
      fs.writeFileSync(
        path.join(badDocDir, 'README.md'),
        '# Inchwise 4.0\nmacOS Windows Monid TikHub BYOK\n![Broken](docs/assets/does-not-exist.png)\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(badDocDir, 'README.en.md'),
        '# Inchwise 4.0\nmacOS Windows Monid TikHub BYOK\n',
        'utf8',
      );
      assert.throws(() => validateBilingualReadmes(badDocDir), /broken relative image link/);

      // 4. Commented-out workflow YAML steps rejected by validateReleaseWorkflowYaml
      const commentedWorkflow = `name: BrokenRelease
jobs:
  build:
    runs-on: macos-15
    # runs-on: windows-latest
    steps:
      - run: echo noop
      # - run: actool Assets.car && cargo tauri build --target universal-apple-darwin --bundles dmg,msi,nsis .exe
`;
      assert.throws(() => validateReleaseWorkflowYaml(commentedWorkflow), /missing Windows runner/);

      const echoSpoofedWorkflow = `name: EchoSpoofedRelease
jobs:
  build:
    runs-on: macos-15
    steps:
      - run: echo "runs-on: windows-latest universal-apple-darwin .dmg actool Assets.car .msi .exe"
`;
      assert.throws(() => validateReleaseWorkflowYaml(echoSpoofedWorkflow), /missing Windows runner/);

      return 'validators rejected commented/non-placeholder .env, legacy config.example, broken README & commented CI YAML';
    },
  },
  {
    id: 'FI-17-T2-04',
    feature: 'FI-17',
    tier: 2,
    title: 'Frozen macos/ CutLoom compatibility boundary vs unapproved brand leaks in new desktop/ code',
    tags: ['fi-17', 'lint', 'compatibility'],
    async run(ctx) {
      // 1. Verify macos/lint.sh when legacy macos/ is present (archived at tag archive/macos-native)
      const dataLocPath = path.join(REPO_ROOT, 'macos', 'Core', 'DataLocations.swift');
      if (fs.existsSync(dataLocPath)) {
        const dataLocSrc = fs.readFileSync(dataLocPath, 'utf8');
        assert.ok(dataLocSrc.includes('CutLoom') || dataLocSrc.includes('MediaWorkbench'));

        if (process.platform === 'darwin') {
          const lintRes = await ctx.sandbox.runCmd('bash', [path.join(REPO_ROOT, 'macos', 'lint.sh')], {
            cwd: REPO_ROOT,
            env: ctx.sandbox.sanitizedChildEnv(),
            timeoutMs: 20000,
          });
          assert.equal(lintRes.status, 0, 'macos/lint.sh must preserve frozen migration identifiers');
        }
      }

      // 2. Negative probe on scanDesktopSourceForLeaks (rejects CutLoom, mdldm, compound tokens like CutLoomApp /
      // cutloom_internal_flag / mdldm_maitian / CutLoomBudget, MediaWorkbench in UI, personal paths,
      // and rejects non-frozen CutLoom occurrences even inside allowlisted Rust files or inside src/)
      const desktopProbe = ctx.sandbox.makeTempDir('fi17-desktop-brand');
      fs.mkdirSync(path.join(desktopProbe, 'src'), { recursive: true });
      fs.mkdirSync(path.join(desktopProbe, 'src-tauri', 'src', 'credentials'), { recursive: true });
      fs.mkdirSync(path.join(desktopProbe, 'src-tauri', 'src', 'sidecar'), { recursive: true });
      fs.writeFileSync(path.join(desktopProbe, 'src', 'preset.ts'), 'export const BRAND = "CutLoom";\n', 'utf8');
      fs.writeFileSync(
        path.join(desktopProbe, 'src', 'leak_compat.ts'),
        'export const SVC = "local.cutloom.native.integrations";\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(desktopProbe, 'src', 'compound_leaks.ts'),
        [
          'export const A = "CutLoomApp";',
          'export const B = "cutloom_internal_flag";',
          'export const C = "mdldm_maitian";',
          'export const D = "CutLoomBudget";',
        ].join('\n'),
        'utf8',
      );
      const badRustSource = [
        `const P: &str = "${['', 'Users', 'alice', 'dev'].join('/')}";`,
        'const L: &str = "mdldm";',
        'const M2: &str = "mdldm_maitian";',
        'const B2: &str = "CutLoomBudget";',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(desktopProbe, 'src-tauri', 'src', 'bad.rs'), badRustSource, 'utf8');
      fs.writeFileSync(
        path.join(desktopProbe, 'src-tauri', 'src', 'credentials', 'keychain.rs'),
        [
          'const SERVICE_NAME: &str = "local.cutloom.native.integrations";',
          'const EXTRA: &str = "CutLoom";',
          'const CAMEL: &str = "CutLoomBudget";',
          'const SNAKE: &str = "ambiguous_cutloom_account";',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(desktopProbe, 'src-tauri', 'src', 'sidecar', 'cli.rs'),
        [
          '"schemaVersion": "cutloom-accounts.v1",',
          '"schemaVersion": "cutloom-widget.v1",',
          '"schemaVersion": "cutloom-other.v1",',
        ].join('\n'),
        'utf8',
      );
      const probeFindings = scanDesktopSourceForLeaks(desktopProbe);
      assert.ok(probeFindings.some((f) => f.file === 'src/preset.ts' && f.rule === 'unapproved-legacy-brand'));
      assert.ok(probeFindings.some((f) => f.file === 'src/leak_compat.ts' && f.rule === 'unapproved-legacy-brand'));
      assert.deepEqual(
        probeFindings.filter((f) => f.file === 'src/compound_leaks.ts'),
        [
          { file: 'src/compound_leaks.ts', line: 1, rule: 'unapproved-legacy-brand' },
          { file: 'src/compound_leaks.ts', line: 2, rule: 'unapproved-legacy-brand' },
          { file: 'src/compound_leaks.ts', line: 3, rule: 'unapproved-legacy-brand' },
          { file: 'src/compound_leaks.ts', line: 4, rule: 'unapproved-legacy-brand' },
        ],
      );
      assert.ok(probeFindings.some((f) => f.file === 'src-tauri/src/bad.rs' && f.line === 1 && f.rule === 'personal-home-path'));
      assert.ok(probeFindings.some((f) => f.file === 'src-tauri/src/bad.rs' && f.line === 2 && f.rule === 'unapproved-legacy-brand'));
      assert.ok(probeFindings.some((f) => f.file === 'src-tauri/src/bad.rs' && f.line === 3 && f.rule === 'unapproved-legacy-brand'));
      assert.ok(probeFindings.some((f) => f.file === 'src-tauri/src/bad.rs' && f.line === 4 && f.rule === 'unapproved-legacy-brand'));
      assert.deepEqual(
        probeFindings.filter((f) => f.file === 'src-tauri/src/credentials/keychain.rs'),
        [
          { file: 'src-tauri/src/credentials/keychain.rs', line: 2, rule: 'unapproved-legacy-brand' },
          { file: 'src-tauri/src/credentials/keychain.rs', line: 3, rule: 'unapproved-legacy-brand' },
          { file: 'src-tauri/src/credentials/keychain.rs', line: 4, rule: 'unapproved-legacy-brand' },
        ],
      );
      assert.deepEqual(
        probeFindings.filter((f) => f.file === 'src-tauri/src/sidecar/cli.rs'),
        [{ file: 'src-tauri/src/sidecar/cli.rs', line: 3, rule: 'unapproved-legacy-brand' }],
      );

      // 3. In --mode app, scan the real desktop/ source tree for unapproved legacy/personal leaks
      if (ctx.mode === 'app') {
        const realDesktopFindings = scanDesktopSourceForLeaks(path.join(REPO_ROOT, 'desktop'));
        assert.deepEqual(
          realDesktopFindings,
          [],
          `Unapproved legacy/personal leaks in desktop/: ${JSON.stringify(realDesktopFindings)}`,
        );
      }

      return 'macos frozen compat preserved + desktop legacy/personal leak scanner verified';
    },
  },
  {
    id: 'FI-17-T2-05',
    feature: 'FI-17',
    tier: 2,
    title: 'Restricted 0o500/0o400 permissions & symlink traps handled safely by secret scanner and sandbox cleanup',
    tags: ['fi-17', 'permissions', 'symlink', 'cleanup'],
    async run(ctx) {
      const sb = createSandbox({ prefix: 'inchwise-fi17-perm-' });
      const sbDir = sb.sandboxDir;
      try {
        const lockedSub = path.join(sb.tmp, 'ro-sub');
        fs.mkdirSync(lockedSub, { recursive: true, mode: 0o700 });
        const roFile = path.join(lockedSub, 'clean.txt');
        fs.writeFileSync(roFile, 'clean open source content\n', 'utf8');
        fs.chmodSync(roFile, 0o400);

        // Symlink pointing outside sandbox must be skipped by scanDirectoryForSecrets (never followed)
        const outsideTarget = path.join(ctx.sandbox.tmp, 'outside-secret.txt');
        fs.writeFileSync(outsideTarget, `leak=${['monid', 'live', ''].join('_')}OutsideTrap123\n`, 'utf8');
        fs.symlinkSync(outsideTarget, path.join(sb.tmp, 'dangling-or-outside-link.txt'));

        // Scan parent before locking subdirs so readdir works while symlink is skipped
        const scan = ctx.guards.scanDirectoryForSecrets(sb.tmp);
        assert.equal(scan.ok, true, 'Secret scanner must skip symlinks safely');

        fs.chmodSync(lockedSub, 0o500);
      } finally {
        sb.cleanup();
      }
      assert.equal(fs.existsSync(sbDir), false, '0o500/0o400 sandbox + symlink must clean up with zero residue');
      return 'symlink skipped by secret scanner + 0o500/0o400 sandbox removed cleanly';
    },
  },
  {
    id: 'FI-17-T2-06',
    feature: 'FI-17',
    tier: 2,
    title: 'Real ~/Library/Application Support/Inchwise/state.json zero-touch & tamper detector SHA-256 parity',
    tags: ['fi-17', 'guards', 'sha256'],
    async run(ctx) {
      const before = ctx.guards.captureRealStateSet();
      const probe = ctx.guards.verifyTamperDetectorSelfCheck(ctx.sandbox.tmp);
      assert.notEqual(probe.beforeHash, probe.afterHash);
      assert.ok(probe.diffs.some((d) => d.includes('sha256 changed')));
      const after = ctx.guards.captureRealStateSet();
      const cmp = ctx.guards.compareStateFingerprints(before, after);
      assert.equal(cmp.ok, true, `Real state.json modified: ${cmp.diffs.join('; ')}`);
      return `tamper detector caught 1-byte mutation; real state untouched`;
    },
  },
];

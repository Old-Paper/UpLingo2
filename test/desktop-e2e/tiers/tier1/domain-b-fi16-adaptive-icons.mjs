import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeTray18x18Pixels,
  buildMenuBarTray18Svg,
  parseIcns,
  parseIco,
  parsePng,
  renderPngInPlaywrightCanvas,
  renderSvgInPlaywrightCanvas,
  resolveMacosBundleIconStrategy,
  resolveWindowsAppsUseLightTheme,
  validateIcoCompleteness,
} from '../../lib/domain-b-visual-ext.mjs';
import { computeContrastRatio, computeRelativeLuminance } from '../../lib/visual.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

export const cases = [
  {
    id: 'FI-16-T1-01',
    feature: 'FI-16',
    tier: 1,
    title: 'Real repo desktop/src-tauri/icons/macos-assets/ & desktop/src-tauri/icons/ PNG/ICNS completeness & parity',
    tags: ['icons', 'macos', 'icns', 'png'],
    async run() {
      const macAssets = path.join(REPO_ROOT, 'desktop', 'src-tauri', 'icons', 'macos-assets');
      const lightPng = parsePng(fs.readFileSync(path.join(macAssets, 'AppIcon-1024.png')));
      const darkPng = parsePng(fs.readFileSync(path.join(macAssets, 'AppIcon-Dark-1024.png')));
      assert.equal(lightPng.width, 1024);
      assert.equal(lightPng.height, 1024);
      assert.equal(lightPng.bitDepth, 8);
      assert.equal(lightPng.colorType, 6);
      assert.equal(darkPng.width, 1024);
      assert.equal(darkPng.height, 1024);
      assert.equal(darkPng.bitDepth, 8);
      assert.equal(darkPng.colorType, 6);

      const lightIcnsBuf = fs.readFileSync(path.join(macAssets, 'AppIcon.icns'));
      const darkIcnsBuf = fs.readFileSync(path.join(macAssets, 'AppIcon-Dark.icns'));
      const lightIcns = parseIcns(lightIcnsBuf);
      const darkIcns = parseIcns(darkIcnsBuf);
      for (const slot of ['ic04', 'ic05', 'ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']) {
        assert.equal(lightIcns.chunkTypes.includes(slot), true, `AppIcon.icns missing ${slot}`);
        assert.equal(darkIcns.chunkTypes.includes(slot), true, `AppIcon-Dark.icns missing ${slot}`);
      }

      const tauriIcons = path.join(REPO_ROOT, 'desktop', 'src-tauri', 'icons');
      assert.deepEqual(parsePng(fs.readFileSync(path.join(tauriIcons, '32x32.png'))).width, 32);
      assert.deepEqual(parsePng(fs.readFileSync(path.join(tauriIcons, '128x128.png'))).width, 128);
      assert.deepEqual(parsePng(fs.readFileSync(path.join(tauriIcons, '128x128@2x.png'))).width, 256);
      const tauriIcnsBuf = fs.readFileSync(path.join(tauriIcons, 'icon.icns'));
      assert.equal(tauriIcnsBuf.equals(lightIcnsBuf), true, 'desktop icon.icns must match macos AppIcon.icns');

      return `verified Light/Dark 1024px PNG + 11-chunk ICNS + desktop/icons parity`;
    },
  },
  {
    id: 'FI-16-T1-02',
    feature: 'FI-16',
    tier: 1,
    title: 'Light vs Dark 1024x1024 pixel & interior luminance diff via Playwright <canvas>',
    tags: ['icons', 'canvas', 'light-dark'],
    async run(ctx) {
      const macAssets = path.join(REPO_ROOT, 'desktop', 'src-tauri', 'icons', 'macos-assets');
      const lightBuf = fs.readFileSync(path.join(macAssets, 'AppIcon-1024.png'));
      const darkBuf = fs.readFileSync(path.join(macAssets, 'AppIcon-Dark-1024.png'));
      assert.equal(lightBuf.equals(darkBuf), false, 'Light and Dark icon bytes must differ');

      return ctx.appDriver.withPage({ html: '<!doctype html><html><body></body></html>' }, async (page) => {
        const lightCanvas = await renderPngInPlaywrightCanvas(page, lightBuf, 1024, 1024);
        const darkCanvas = await renderPngInPlaywrightCanvas(page, darkBuf, 1024, 1024);
        assert.equal(lightCanvas.naturalWidth, 1024);
        assert.equal(darkCanvas.naturalWidth, 1024);

        let lightLumSum = 0;
        let darkLumSum = 0;
        let darkPaperCount = 0;
        let interiorCount = 0;
        let diffCount = 0;
        for (let y = 256; y < 768; y += 4) {
          for (let x = 256; x < 768; x += 4) {
            const idx = (y * 1024 + x) * 4;
            const lr = lightCanvas.rgba[idx];
            const lg = lightCanvas.rgba[idx + 1];
            const lb = lightCanvas.rgba[idx + 2];
            const dr = darkCanvas.rgba[idx];
            const dg = darkCanvas.rgba[idx + 1];
            const db = darkCanvas.rgba[idx + 2];
            const lLum = computeRelativeLuminance({ r: lr, g: lg, b: lb });
            const dLum = computeRelativeLuminance({ r: dr, g: dg, b: db });
            lightLumSum += lLum;
            darkLumSum += dLum;
            if (dLum <= 0.05) darkPaperCount += 1;
            if (Math.abs(lr - dr) + Math.abs(lg - dg) + Math.abs(lb - db) > 30) {
              diffCount += 1;
            }
            interiorCount += 1;
          }
        }
        const lightMeanLum = lightLumSum / interiorCount;
        const darkMeanLum = darkLumSum / interiorCount;
        const darkPaperRatio = darkPaperCount / interiorCount;
        const diffRatio = diffCount / interiorCount;
        assert.ok(lightMeanLum >= 0.70, `Light icon interior lum ${lightMeanLum.toFixed(3)} < 0.70`);
        assert.ok(darkMeanLum <= 0.25, `Dark icon interior lum ${darkMeanLum.toFixed(3)} > 0.25`);
        assert.ok(darkPaperRatio >= 0.65, `Dark icon paper-pixel ratio ${darkPaperRatio.toFixed(3)} < 0.65`);
        assert.ok(diffRatio >= 0.60, `Light vs Dark differing pixel ratio ${diffRatio.toFixed(3)} < 0.60`);
        return `lightLum=${lightMeanLum.toFixed(3)} darkLum=${darkMeanLum.toFixed(3)} darkPaper=${darkPaperRatio.toFixed(2)} diffRatio=${diffRatio.toFixed(3)}`;
      });
    },
  },
  {
    id: 'FI-16-T1-03',
    feature: 'FI-16',
    tier: 1,
    title: 'Windows multi-size icon.ico (16, 24, 32, 48, 64, 128, 256px) binary parser & IHDR validation',
    tags: ['icons', 'windows', 'ico'],
    async run() {
      const icoPath = path.join(REPO_ROOT, 'desktop', 'src-tauri', 'icons', 'icon.ico');
      const parsed = parseIco(fs.readFileSync(icoPath));
      const sizes = validateIcoCompleteness(parsed, [16, 24, 32, 48, 64, 128, 256]);
      for (const entry of parsed.entries) {
        assert.equal(entry.payload.format, 'png', `Expected PNG payload for ${entry.width}x${entry.height}`);
        assert.equal(entry.payload.colorType, 6, `Expected RGBA colorType=6 for ${entry.width}x${entry.height}`);
      }
      return `icon.ico entries verified: ${sizes.join(', ')}`;
    },
  },
  {
    id: 'FI-16-T1-04',
    feature: 'FI-16',
    tier: 1,
    title: 'macOS CI Assets.car + CFBundleIconName vs local static fallback (INCHWISE_STATIC_ICON & AppleInterfaceStyle)',
    tags: ['icons', 'macos', 'assets-car', 'anti-flicker'],
    async run(ctx) {
      const ciStrategy = resolveMacosBundleIconStrategy({
        hasActool: true,
        hasLight1024: true,
        hasDark1024: true,
      });
      assert.equal(ciStrategy.mode, 'actool-car');
      assert.equal(ciStrategy.assetsCarCompiled, true);
      assert.equal(ciStrategy.injectCFBundleIconName, true);
      assert.equal(ciStrategy.cfBundleIconName, 'AppIcon');
      assert.equal(ciStrategy.xcassetsContentsJson.images.length, 2);
      assert.equal(ciStrategy.xcassetsContentsJson.images[1].appearances[0].value, 'dark');

      const autoDark = resolveMacosBundleIconStrategy({
        hasActool: false,
        staticIconEnv: 'auto',
        appleInterfaceStyle: 'Dark',
      });
      assert.equal(autoDark.mode, 'static-fallback');
      assert.equal(autoDark.injectCFBundleIconName, false);
      assert.equal(autoDark.selectedIcns, 'AppIcon-Dark.icns');

      const autoLight = resolveMacosBundleIconStrategy({
        hasActool: false,
        staticIconEnv: 'auto',
        appleInterfaceStyle: null,
      });
      assert.equal(autoLight.selectedIcns, 'AppIcon.icns');

      const explicitDark = resolveMacosBundleIconStrategy({
        hasActool: false,
        staticIconEnv: 'dark',
        appleInterfaceStyle: null,
      });
      assert.equal(explicitDark.selectedIcns, 'AppIcon-Dark.icns');

      const legacyInfoPlist = path.join(REPO_ROOT, 'macos', 'Info.plist');
      if (fs.existsSync(legacyInfoPlist)) {
        const infoPlist = fs.readFileSync(legacyInfoPlist, 'utf8');
        assert.ok(infoPlist.includes('<key>CFBundleIconFile</key>'));
      }

      if (ctx.mode === 'app') {
        const tauriConfPath = path.join(REPO_ROOT, 'desktop', 'src-tauri', 'tauri.conf.json');
        assert.equal(fs.existsSync(tauriConfPath), true, `Missing ${tauriConfPath}`);
        const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
        const configuredIcons = tauriConf?.bundle?.icon || [];
        assert.ok(configuredIcons.length >= 5, 'tauri.conf.json bundle.icon must declare multi-platform icons');
        for (const relIcon of configuredIcons) {
          const absIcon = path.join(REPO_ROOT, 'desktop', 'src-tauri', relIcon);
          assert.equal(fs.existsSync(absIcon), true, `Configured bundle icon missing: ${absIcon}`);
        }

        const workflowsDir = path.join(REPO_ROOT, '.github', 'workflows');
        assert.equal(
          fs.existsSync(workflowsDir),
          true,
          '--mode app requires .github/workflows/*.yml with macos-15 actool Assets.car release build',
        );
        const ymlFiles = fs.readdirSync(workflowsDir).filter((f) => /\.ya?ml$/i.test(f));
        assert.ok(ymlFiles.length > 0, 'No GitHub Actions workflow files found in .github/workflows/');
        const combinedWorkflows = ymlFiles
          .map((f) => fs.readFileSync(path.join(workflowsDir, f), 'utf8'))
          .join('\n');
        assert.ok(
          combinedWorkflows.includes('macos-15') && combinedWorkflows.includes('actool') && combinedWorkflows.includes('Assets.car'),
          'GitHub Actions release workflows must run actool on macos-15 to compile Assets.car',
        );

        if (ctx.appDriver.appBin) {
          await ctx.appDriver.verifyBinaryLaunchContract();
          if (ctx.appDriver.appBin.includes('.app/')) {
            const contentsDir = ctx.appDriver.appBin.split('.app/')[0] + '.app/Contents';
            const resDir = path.join(contentsDir, 'Resources');
            assert.equal(
              fs.existsSync(path.join(resDir, 'AppIcon.icns')) || fs.existsSync(path.join(resDir, 'Assets.car')),
              true,
              `macOS .app bundle missing AppIcon.icns or Assets.car in ${resDir}`,
            );
          }
        }
      }

      return 'macOS Assets.car CI contract & static fallback matrix verified';
    },
  },
  {
    id: 'FI-16-T1-05',
    feature: 'FI-16',
    tier: 1,
    title: 'Windows AppsUseLightTheme registry mapping (1 -> Light, 0 -> Dark, hex/int formats)',
    tags: ['icons', 'windows', 'registry'],
    async run() {
      for (const raw of [1, '1', '0x1', '0x00000001']) {
        const res = resolveWindowsAppsUseLightTheme(raw);
        assert.equal(res.lightTheme, true);
        assert.equal(res.trayVariant, 'light');
        assert.equal(res.defaulted, false);
      }
      for (const raw of [0, '0', '0x0', '0x00000000']) {
        const res = resolveWindowsAppsUseLightTheme(raw);
        assert.equal(res.lightTheme, false);
        assert.equal(res.trayVariant, 'dark');
        assert.equal(res.defaulted, false);
      }
      return 'Windows AppsUseLightTheme 1/0 & DWORD hex mappings verified';
    },
  },
  {
    id: 'FI-16-T1-06',
    feature: 'FI-16',
    tier: 1,
    title: '18x18 tray icon Playwright <canvas> rendering & Light/Dark menu bar contrast',
    tags: ['icons', 'tray-icon', 'canvas', 'contrast'],
    async run(ctx) {
      return ctx.appDriver.withPage({ html: '<!doctype html><html><body></body></html>' }, async (page) => {
        const lightSvg = buildMenuBarTray18Svg('#1A1A1D');
        const darkSvg = buildMenuBarTray18Svg('#F1F0EB');

        const lightRgba = await renderSvgInPlaywrightCanvas(page, lightSvg, 18, 18);
        const darkRgba = await renderSvgInPlaywrightCanvas(page, darkSvg, 18, 18);

        const lightMetrics = analyzeTray18x18Pixels(lightRgba, 18, 18);
        const darkMetrics = analyzeTray18x18Pixels(darkRgba, 18, 18);
        assert.equal(lightMetrics.isCrispGlyph, true, `Light 18x18 glyph failed clarity: ${JSON.stringify(lightMetrics)}`);
        assert.equal(darkMetrics.isCrispGlyph, true, `Dark 18x18 glyph failed clarity: ${JSON.stringify(darkMetrics)}`);

        const lightContrast = computeContrastRatio('#1A1A1D', '#FAF7F2');
        const darkContrast = computeContrastRatio('#F1F0EB', '#161412');
        assert.ok(lightContrast >= 12);
        assert.ok(darkContrast >= 12);
        return `18x18 tray crispness verified (opaque=${lightMetrics.opaqueFraction.toFixed(2)}, edges=${lightMetrics.edgeTransitions})`;
      });
    },
  },
];

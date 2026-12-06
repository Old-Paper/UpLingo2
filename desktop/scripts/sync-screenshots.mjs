import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const targetDir = resolve(repoRoot, 'docs/screenshots');

const MAPPINGS = [
  ['/tmp/inchwise_m2_3_screenshots/01_byok_wizard_light.png', 'byok-wizard-light.png'],
  ['/tmp/inchwise_m2_3_screenshots/02_today_overview_light.png', 'today-light.png'],
  ['/tmp/inchwise_m2_3_screenshots/02_today_overview_dark.png', 'today-dark.png'],
  ['/tmp/inchwise_m2_3_screenshots/02b_command_palette_light.png', 'command-palette-light.png'],
  ['/tmp/inchwise_m2_3_screenshots/03a_accounts_page_light.png', 'accounts-light.png'],
  ['/tmp/inchwise_m2_3_screenshots/03a_accounts_page_dark.png', 'accounts-dark.png'],
  ['/tmp/inchwise_m2_3_screenshots/04_settings_page_light.png', 'settings-light.png'],
  ['/tmp/inchwise_m2_3_screenshots/05_tray_card_light.png', 'tray-card-light.png'],
  ['/tmp/inchwise_m2_3_screenshots/05_tray_card_dark.png', 'tray-card-dark.png'],
  ['/tmp/inchwise_m3_3_screenshots/01_review_page_light.png', 'review-light.png'],
  ['/tmp/inchwise_m3_3_screenshots/01_review_page_dark.png', 'review-dark.png'],
  ['/tmp/inchwise_m3_3_screenshots/02_schedule_page_light.png', 'schedule-light.png'],
  ['/tmp/inchwise_m3_3_screenshots/02_schedule_page_dark.png', 'schedule-dark.png'],
  ['/tmp/inchwise_m3_3_screenshots/03_benchmark_page_light.png', 'benchmark-light.png'],
  ['/tmp/inchwise_m3_3_screenshots/03_benchmark_page_dark.png', 'benchmark-dark.png'],
];

mkdirSync(targetDir, { recursive: true });
let copied = 0;
const missing = [];

for (const [src, destName] of MAPPINGS) {
  if (!existsSync(src)) {
    missing.push(src);
    continue;
  }
  copyFileSync(src, resolve(targetDir, destName));
  copied += 1;
}

if (missing.length > 0) {
  console.error(
    `Missing ${missing.length} screenshots (run Playwright 05 & 08 specs first):\n${missing.join('\n')}`,
  );
  process.exit(1);
}

console.log(`Synced ${copied} verified screenshots into ${targetDir}`);

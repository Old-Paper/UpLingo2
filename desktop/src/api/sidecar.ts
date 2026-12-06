import { invoke, isTauri } from '@tauri-apps/api/core';
import { isDemoBridgeActive } from './bridge';

export interface SidecarBrandInput {
  brand: string;
  targetBrand?: string | null;
  only?: string[] | null;
}

export interface SidecarCollectInput {
  brand?: string | null;
  targetBrand?: string | null;
  only?: string[] | null;
}

export interface SidecarCommentsInput {
  brand: string;
  targetBrand?: string | null;
  work?: string | null;
  only?: string[] | null;
}

export type SidecarWidgetControlAction = 'start' | 'stop' | 'copyInstallUrl';

export interface SidecarWidgetControlInput {
  action: SidecarWidgetControlAction;
}

export interface SidecarPlatformHealthDto {
  platform: string;
  slug: string;
  loggedIn: boolean;
  /** Not checked (no rules, no browser): neither signed in nor signed out. */
  skipped?: boolean;
  detail: string;
}

export interface SidecarDoctorResult {
  ok: boolean;
  brand: string;
  summary: string;
  lines: string[];
  platformStates?: SidecarPlatformHealthDto[];
  exitCode: number;
  rawOutput: string;
}

export interface SidecarLoginResult {
  ok: boolean;
  brand: string;
  message: string;
  exitCode: number;
}

export interface SidecarCollectResult {
  ok: boolean;
  summary: string;
  updatedDays: number;
  pendingDays: number;
  keptDays: number;
  problems: string[];
  inboxImported: number;
  revision: number;
  rawOutput: string;
}

export interface SidecarCommentsResult {
  ok: boolean;
  summary: string;
  files: number;
  comments: number;
  truncated: number;
  errors: string[];
  rawOutput: string;
}

export interface SidecarWidgetStatus {
  running: boolean;
  port: number;
  baseUrl: string;
  maskedToken: string;
  tokenConfigured: boolean;
  sidecarReady: boolean;
  nodeReady: boolean;
  nodeVersion: string | null;
  browserReady: boolean;
  browserName: string | null;
  configPath: string | null;
  lastMessage: string | null;
}

export interface SidecarWidgetControlResult {
  running: boolean;
  message: string;
  installUrl: string | null;
  status: SidecarWidgetStatus;
}

export interface SidecarMockDriver {
  doctor(input: SidecarBrandInput): Promise<SidecarDoctorResult>;
  login(input: SidecarBrandInput): Promise<SidecarLoginResult>;
  collect(input: SidecarCollectInput): Promise<SidecarCollectResult>;
  fetchComments(input: SidecarCommentsInput): Promise<SidecarCommentsResult>;
  widgetStatus(): Promise<SidecarWidgetStatus>;
  widgetControl(input: SidecarWidgetControlInput): Promise<SidecarWidgetControlResult>;
}

const MOCK_RAW_TOKEN = 'mock_secret_widget_token_abcdef1234567890';
const MOCK_MASKED_TOKEN = 'mock...7890';

export const SIDECAR_SLUG_TO_LABEL: Readonly<Record<string, string>> = {
  bilibili: 'B站',
  xhs: '小红书',
  douyin: '抖音',
  channels: '视频号',
  youtube: 'YouTube',
  x: 'X',
  instagram: 'Instagram',
  tiktok: 'TikTok',
};

const PLATFORM_ALIAS_TO_SLUG: Readonly<Record<string, string>> = {
  bilibili: 'bilibili',
  b站: 'bilibili',
  b: 'bilibili',
  xiaohongshu: 'xhs',
  xhs: 'xhs',
  小红书: 'xhs',
  douyin: 'douyin',
  抖音: 'douyin',
  shipinhao: 'channels',
  wechatchannels: 'channels',
  wechat_channels: 'channels',
  channels: 'channels',
  视频号: 'channels',
  youtube: 'youtube',
  yt: 'youtube',
  x: 'x',
  twitter: 'x',
  instagram: 'instagram',
  ig: 'instagram',
  tiktok: 'tiktok',
};

export function platformToSidecarSlug(platform: string | null | undefined): string | null {
  const key = (platform ?? '').trim().toLowerCase();
  if (!key) return null;
  return PLATFORM_ALIAS_TO_SLUG[key] ?? null;
}

export function sidecarSlugToLabel(slug: string): string {
  const resolved = platformToSidecarSlug(slug);
  return (resolved && SIDECAR_SLUG_TO_LABEL[resolved]) || slug;
}

export class InMemorySidecarMock implements SidecarMockDriver {
  private running = false;
  private port = 8787;
  private host = '192.168.1.88';
  private lastMessage: string | null = null;
  public nodeReady = true;
  public nodeVersion: string | null = 'v22.14.0';
  public browserReady = true;
  public browserName: string | null = 'Google Chrome';

  private snapshotStatus(): SidecarWidgetStatus {
    return {
      running: this.running,
      port: this.port,
      baseUrl: `http://${this.host}:${this.port}`,
      maskedToken: MOCK_MASKED_TOKEN,
      tokenConfigured: true,
      sidecarReady: true,
      nodeReady: this.nodeReady,
      nodeVersion: this.nodeVersion,
      browserReady: this.browserReady,
      browserName: this.browserName,
      configPath: 'sidecar/config.json',
      lastMessage: this.lastMessage,
    };
  }

  async doctor(input: SidecarBrandInput): Promise<SidecarDoctorResult> {
    const brand = input.brand.trim() || '默认品牌';
    const summary = `[${brand}:9335]\nB站：已登录\n视频号：已登录`;
    this.lastMessage = summary;
    return {
      ok: true,
      brand,
      summary,
      lines: [`[${brand}:9335]`, 'B站：已登录', '视频号：已登录'],
      platformStates: [
        { platform: 'B站', slug: 'bilibili', loggedIn: true, detail: '已登录' },
        { platform: '视频号', slug: 'channels', loggedIn: true, detail: '已登录' },
      ],
      exitCode: 0,
      rawOutput: `[${brand}:9335]\nB站：✅ 已登录\n视频号：✅ 已登录`,
    };
  }

  async login(input: SidecarBrandInput): Promise<SidecarLoginResult> {
    const brand = input.brand.trim() || '默认品牌';
    let message: string;
    if (Array.isArray(input.only)) {
      const slugs = Array.from(
        new Set(
          input.only
            .map((raw) => platformToSidecarSlug(raw))
            .filter((s): s is string => Boolean(s)),
        ),
      );
      if (slugs.length === 0) {
        message = `品牌「${brand}」没有可打开的平台，未打开登录页`;
      } else {
        const names = slugs.map((slug) => sidecarSlugToLabel(slug)).join('、');
        message = `已在品牌「${brand}」专用 Chrome 打开 ${names} 的登录页`;
      }
    } else {
      message = `已在品牌「${brand}」专用 Chrome 打开已添加平台的登录页`;
    }
    this.lastMessage = message;
    return {
      ok: true,
      brand,
      message,
      exitCode: 0,
    };
  }

  async collect(input: SidecarCollectInput): Promise<SidecarCollectResult> {
    const label = input.brand?.trim() ? `「${input.brand.trim()}」` : '';
    const summary = `${label}采集完成：1 天的粉丝数已更新，「今天」和曲线已同步。`;
    this.lastMessage = summary;
    return {
      ok: true,
      summary,
      updatedDays: 1,
      pendingDays: 0,
      keptDays: 0,
      problems: [],
      inboxImported: 0,
      revision: 1,
      rawOutput: '{}',
    };
  }

  async fetchComments(input: SidecarCommentsInput): Promise<SidecarCommentsResult> {
    const brand = input.brand.trim() || '默认品牌';
    const summary = `「${brand}」拉到 2 条作品的 18 条评论（含楼中楼）。到「复盘」里点开作品就能看。`;
    this.lastMessage = summary;
    return {
      ok: true,
      summary,
      files: 2,
      comments: 18,
      truncated: 0,
      errors: [],
      rawOutput: '{}',
    };
  }

  async widgetStatus(): Promise<SidecarWidgetStatus> {
    return this.snapshotStatus();
  }

  async widgetControl(input: SidecarWidgetControlInput): Promise<SidecarWidgetControlResult> {
    if (input.action === 'start') {
      this.running = true;
      this.lastMessage = `iPhone 只读小组件网关运行中：http://${this.host}:${this.port}（端口 ${this.port}）`;
      return {
        running: true,
        message: this.lastMessage,
        installUrl: null,
        status: this.snapshotStatus(),
      };
    }
    if (input.action === 'stop') {
      this.running = false;
      this.lastMessage = '已停止 iPhone 小组件只读网关';
      return {
        running: false,
        message: this.lastMessage,
        installUrl: null,
        status: this.snapshotStatus(),
      };
    }
    const installUrl = `http://${this.host}:${this.port}/widget?t=${MOCK_RAW_TOKEN}`;
    this.lastMessage = `已生成 iPhone Scriptable 小组件安装地址（端口 ${this.port}，只读口令 ${MOCK_MASKED_TOKEN}）`;
    return {
      running: this.running,
      message: this.lastMessage,
      installUrl,
      status: this.snapshotStatus(),
    };
  }
}

declare global {
  interface Window {
    __INCHWISE_MOCK_SIDECAR__?: SidecarMockDriver;
  }
}

let defaultMock = new InMemorySidecarMock();
let demoSidecarMock = new InMemorySidecarMock();
let mockOverride: SidecarMockDriver | null = null;

export function setSidecarMockOverride(mock: SidecarMockDriver | null): void {
  mockOverride = mock;
}

export function resetSidecarMock(): InMemorySidecarMock {
  defaultMock = new InMemorySidecarMock();
  demoSidecarMock = new InMemorySidecarMock();
  mockOverride = null;
  return defaultMock;
}

function getMockDriver(): SidecarMockDriver {
  if (isDemoBridgeActive()) {
    return demoSidecarMock;
  }
  if (typeof window !== 'undefined' && window.__INCHWISE_MOCK_SIDECAR__) {
    return window.__INCHWISE_MOCK_SIDECAR__;
  }
  return mockOverride ?? defaultMock;
}

export async function sidecarDoctor(input: SidecarBrandInput): Promise<SidecarDoctorResult> {
  if (!isDemoBridgeActive() && isTauri()) {
    return invoke<SidecarDoctorResult>('sidecar_doctor', { input });
  }
  return getMockDriver().doctor(input);
}

export async function sidecarLogin(input: SidecarBrandInput): Promise<SidecarLoginResult> {
  if (!isDemoBridgeActive() && isTauri()) {
    return invoke<SidecarLoginResult>('sidecar_login', { input });
  }
  return getMockDriver().login(input);
}

export async function sidecarCollect(
  input: SidecarCollectInput = {},
): Promise<SidecarCollectResult> {
  if (!isDemoBridgeActive() && isTauri()) {
    return invoke<SidecarCollectResult>('sidecar_collect', { input });
  }
  return getMockDriver().collect(input);
}

export async function sidecarFetchComments(
  input: SidecarCommentsInput,
): Promise<SidecarCommentsResult> {
  if (!isDemoBridgeActive() && isTauri()) {
    return invoke<SidecarCommentsResult>('sidecar_fetch_comments', { input });
  }
  return getMockDriver().fetchComments(input);
}

export async function sidecarWidgetStatus(): Promise<SidecarWidgetStatus> {
  if (!isDemoBridgeActive() && isTauri()) {
    return invoke<SidecarWidgetStatus>('sidecar_widget_status');
  }
  return getMockDriver().widgetStatus();
}

export async function sidecarWidgetControl(
  input: SidecarWidgetControlInput,
): Promise<SidecarWidgetControlResult> {
  if (!isDemoBridgeActive() && isTauri()) {
    return invoke<SidecarWidgetControlResult>('sidecar_widget_control', { input });
  }
  return getMockDriver().widgetControl(input);
}

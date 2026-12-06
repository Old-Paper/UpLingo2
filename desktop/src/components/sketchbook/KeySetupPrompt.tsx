import { useNavigation } from '../../state/navigation';
import { SketchButton } from './SketchButton';

export interface KeySetupPromptProps {
  /** 'gateway' (Monid/TikHub) | 'ai' (DeepSeek/OpenAI-Compatible) */
  kind: 'gateway' | 'ai';
  description?: string;
  variant?: 'inline' | 'banner';
  onConfigure?: () => void;
  testId?: string;
}

export function KeySetupPrompt({
  kind,
  description,
  variant = 'banner',
  onConfigure,
  testId = 'goto-configure-key',
}: KeySetupPromptProps) {
  const { openSetupWizard, isSetupWizardOpen } = useNavigation();
  if (isSetupWizardOpen) {
    return null;
  }
  const defaultTitle =
    kind === 'gateway'
      ? '尚未配置数据网关密钥（Monid / TikHub）'
      : '尚未配置 AI 复盘密钥（DeepSeek / OpenAI-Compatible）';
  const defaultDesc =
    description ??
    (kind === 'gateway'
      ? '当前可使用手动录入、CSV 导入或浏览器助手扫码同步；配置后可一键拉取 6 平台粉丝与作品数据。'
      : '配置后可使用评论 AI 总结与 5 模块对标拆解；本地规则分析仍可免费使用。');

  const handleClick = () => {
    if (onConfigure) {
      onConfigure();
      return;
    }
    openSetupWizard(kind === 'ai' ? 2 : 1);
  };

  if (variant === 'inline') {
    return (
      <div className="sketch-key-prompt-inline" data-kind={kind}>
        <span>{description ?? defaultTitle}</span>
        <SketchButton
          variant="inline"
          size="sm"
          onClick={handleClick}
          data-testid={testId}
        >
          去配置密钥…
        </SketchButton>
      </div>
    );
  }

  return (
    <div className="sketch-banner sketch-banner--info" data-kind={kind}>
      <div className="sketch-banner-body">
        <p className="sketch-banner-title">{defaultTitle}</p>
        <p className="sketch-banner-desc">{defaultDesc}</p>
      </div>
      <div className="sketch-banner-actions">
        <SketchButton
          variant="quiet"
          size="sm"
          onClick={handleClick}
          data-testid={testId}
        >
          去配置密钥…
        </SketchButton>
      </div>
    </div>
  );
}

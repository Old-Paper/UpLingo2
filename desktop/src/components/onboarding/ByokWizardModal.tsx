import { useEffect, useId, useRef, useState } from 'react';
import { saveCredentials, type SaveCredentialsInput } from '../../api';
import { useModalDialog } from '../../hooks/useDesktopWindowPolish';
import { useNavigation } from '../../state/navigation';
import { updateUiPreferences } from '../../state/preferences';
import { useWorkspace } from '../../state/workspace';
import { SketchButton } from '../sketchbook';
import {
  AiStep,
  DEFAULT_AI_MODEL,
  DEFAULT_DEEPSEEK_BASE_URL,
  type AiPreset,
} from './AiStep';
import {
  GatewayStep,
  redactSecretFromMessage,
  stripBearerPrefix,
  type GatewayChoice,
} from './GatewayStep';

export function ByokWizardModal() {
  const {
    isSetupWizardOpen,
    wizardInitialStep,
    closeSetupWizard,
  } = useNavigation();
  const { snapshot, refreshSnapshot, isDemoMode, enterDemoMode } = useWorkspace();
  const credentialsStatus = snapshot?.credentialsStatus ?? null;

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const wasOpenRef = useRef(false);
  const titleId = useId();

  const [openSessionId, setOpenSessionId] = useState(0);
  const [step, setStep] = useState<1 | 2>(wizardInitialStep);
  const [gatewayChoice, setGatewayChoice] = useState<GatewayChoice>('monid');
  const [monidKey, setMonidKey] = useState('');
  const [tikhubKey, setTikhubKey] = useState('');

  const [aiPreset, setAiPreset] = useState<AiPreset>('deepseek');
  const [aiBaseUrl, setAiBaseUrl] = useState(DEFAULT_DEEPSEEK_BASE_URL);
  const [aiModel, setAiModel] = useState(DEFAULT_AI_MODEL);
  const [aiApiKey, setAiApiKey] = useState('');

  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const clearSensitiveDrafts = () => {
    setMonidKey('');
    setTikhubKey('');
    setAiApiKey('');
    setSaveError(null);
    setOpenSessionId((prev) => prev + 1);
  };

  // Sync step, initial defaults, and clear sensitive drafts ONLY on open/close edge
  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isSetupWizardOpen;

    if (!wasOpen && isSetupWizardOpen) {
      setStep(wizardInitialStep);
      setSaveError(null);
      setMonidKey('');
      setTikhubKey('');
      setAiApiKey('');
      setOpenSessionId((prev) => prev + 1);
      if (credentialsStatus) {
        if (credentialsStatus.dataSource === 'tikHub') {
          setGatewayChoice('tikHub');
        } else if (credentialsStatus.dataSource === 'monid') {
          setGatewayChoice('monid');
        } else if (credentialsStatus.tikhub.configured && !credentialsStatus.monid.configured) {
          setGatewayChoice('tikHub');
        } else {
          setGatewayChoice('monid');
        }
        setAiBaseUrl(credentialsStatus.ai.baseUrl || DEFAULT_DEEPSEEK_BASE_URL);
        setAiModel(credentialsStatus.ai.model || DEFAULT_AI_MODEL);
        setAiPreset(
          credentialsStatus.ai.baseUrl &&
            credentialsStatus.ai.baseUrl !== DEFAULT_DEEPSEEK_BASE_URL
            ? 'openaiCompatible'
            : 'deepseek',
        );
      } else {
        setGatewayChoice('monid');
        setAiBaseUrl(DEFAULT_DEEPSEEK_BASE_URL);
        setAiModel(DEFAULT_AI_MODEL);
        setAiPreset('deepseek');
      }
    } else if (wasOpen && !isSetupWizardOpen) {
      setMonidKey('');
      setTikhubKey('');
      setAiApiKey('');
      setSaveError(null);
      setOpenSessionId((prev) => prev + 1);
    }
  }, [isSetupWizardOpen, wizardInitialStep, credentialsStatus]);

  useModalDialog(dialogRef, isSetupWizardOpen);

  const handleClose = () => {
    if (saving) return;
    clearSensitiveDrafts();
    updateUiPreferences({ onboardingCompleted: true });
    closeSetupWizard();
  };

  const handleEnterDemoFromWizard = async () => {
    if (saving) return;
    clearSensitiveDrafts();
    updateUiPreferences({ onboardingCompleted: true });
    closeSetupWizard();
    await enterDemoMode();
  };

  const buildIncrementalInput = (includeAi: boolean): SaveCredentialsInput | null => {
    const input: SaveCredentialsInput = {};
    let hasChanges = false;

    const cleanMonid = stripBearerPrefix(monidKey);
    const cleanTikhub = stripBearerPrefix(tikhubKey);
    const cleanAiKey = stripBearerPrefix(aiApiKey);

    if (gatewayChoice === 'monid' && cleanMonid) {
      input.monidApiKey = { action: 'set', value: cleanMonid };
      input.dataSource = 'monid';
      hasChanges = true;
    } else if (gatewayChoice === 'tikHub' && cleanTikhub) {
      input.tikhubApiKey = { action: 'set', value: cleanTikhub };
      input.dataSource = 'tikHub';
      hasChanges = true;
    }

    if (includeAi) {
      if (cleanAiKey) {
        input.aiApiKey = { action: 'set', value: cleanAiKey };
        hasChanges = true;
      }
      const trimmedBaseUrl = aiBaseUrl.trim();
      const initialBaseUrl = credentialsStatus?.ai.baseUrl || DEFAULT_DEEPSEEK_BASE_URL;
      if (trimmedBaseUrl && trimmedBaseUrl !== initialBaseUrl) {
        input.aiBaseUrl = { action: 'set', value: trimmedBaseUrl };
        hasChanges = true;
      } else if (cleanAiKey && trimmedBaseUrl && trimmedBaseUrl !== DEFAULT_DEEPSEEK_BASE_URL) {
        input.aiBaseUrl = { action: 'set', value: trimmedBaseUrl };
        hasChanges = true;
      }

      const trimmedModel = aiModel.trim();
      const initialModel = credentialsStatus?.ai.model || DEFAULT_AI_MODEL;
      if (trimmedModel && trimmedModel !== initialModel) {
        input.aiModel = { action: 'set', value: trimmedModel };
        hasChanges = true;
      }
    }

    if (!hasChanges) {
      return null;
    }

    if (credentialsStatus?.canPersist) {
      input.preferLocalFile = true;
    }

    return input;
  };

  const handleFinish = async (includeAi: boolean) => {
    if (savingRef.current || saving) return;
    savingRef.current = true;
    setSaveError(null);
    const payload = buildIncrementalInput(includeAi);
    if (!payload) {
      try {
        clearSensitiveDrafts();
        updateUiPreferences({ onboardingCompleted: true });
        closeSetupWizard();
      } finally {
        savingRef.current = false;
      }
      return;
    }

    setSaving(true);
    try {
      await saveCredentials(payload);
      await refreshSnapshot();
      clearSensitiveDrafts();
      updateUiPreferences({ onboardingCompleted: true });
      closeSetupWizard();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      let safe = redactSecretFromMessage(raw, monidKey);
      safe = redactSecretFromMessage(safe, tikhubKey);
      safe = redactSecretFromMessage(safe, aiApiKey);
      setSaveError(safe);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="sketch-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="byok-wizard-dialog"
      onCancel={(e) => {
        e.preventDefault();
        handleClose();
      }}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = '';
        }
        if (isSetupWizardOpen) {
          handleClose();
        }
      }}
    >
      <div className="sketch-dialog-header">
        <div>
          <h1 id={titleId} className="sketch-dialog-title">
            配置你的 Inchwise 数据与 AI 密钥（BYOK）
          </h1>
          <p className="sketch-dialog-subtitle">
            支持 Monid / TikHub 双数据网关与 DeepSeek / OpenAI-Compatible 模型，也可暂不配密钥先体验本地工作台。
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <div className="sketch-step-indicator" aria-label="引导步骤">
            <span
              className="sketch-step-pill"
              data-active={step === 1 ? 'true' : 'false'}
              aria-current={step === 1 ? 'step' : undefined}
            >
              1. 数据网关
            </span>
            <span aria-hidden="true">→</span>
            <span
              className="sketch-step-pill"
              data-active={step === 2 ? 'true' : 'false'}
              aria-current={step === 2 ? 'step' : undefined}
            >
              2. AI 模型
            </span>
          </div>
          <button
            type="button"
            className="sketch-dialog-close-btn"
            onClick={handleClose}
            aria-label="关闭引导向导"
            title="关闭引导向导"
            disabled={saving}
          >
            ×
          </button>
        </div>
      </div>

      <div className="sketch-dialog-body sketch-scrollable">
        {step === 1 ? (
          <GatewayStep
            choice={gatewayChoice}
            onChoiceChange={setGatewayChoice}
            monidKey={monidKey}
            onMonidKeyChange={setMonidKey}
            tikhubKey={tikhubKey}
            onTikhubKeyChange={setTikhubKey}
            credentialsStatus={credentialsStatus}
            resetNonce={openSessionId}
          />
        ) : (
          <AiStep
            preset={aiPreset}
            onPresetChange={setAiPreset}
            baseUrl={aiBaseUrl}
            onBaseUrlChange={setAiBaseUrl}
            model={aiModel}
            onModelChange={setAiModel}
            apiKey={aiApiKey}
            onApiKeyChange={setAiApiKey}
            credentialsStatus={credentialsStatus}
            resetNonce={openSessionId}
          />
        )}

        {saveError ? (
          <div className="sketch-feedback sketch-feedback--error" role="alert">
            保存凭据失败：{saveError}
          </div>
        ) : null}
      </div>

      <div className="sketch-dialog-footer">
        {step === 1 ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <SketchButton
                variant="quiet"
                onClick={handleClose}
                disabled={saving}
              >
                稍后再说
              </SketchButton>
              {!isDemoMode ? (
                <SketchButton
                  variant="inline"
                  onClick={() => void handleEnterDemoFromWizard()}
                  disabled={saving}
                  data-testid="wizard-enter-demo-btn"
                >
                  先看示例工作区
                </SketchButton>
              ) : null}
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              {gatewayChoice === 'none' ? (
                <SketchButton
                  variant="primaryInk"
                  onClick={() => void handleFinish(false)}
                  disabled={saving}
                  data-testid="wizard-skip-gateway-finish"
                >
                  直接进入工作区
                </SketchButton>
              ) : null}
              <SketchButton
                variant={gatewayChoice === 'none' ? 'quiet' : 'primaryInk'}
                onClick={() => {
                  setSaveError(null);
                  setStep(2);
                }}
                disabled={saving}
                data-testid="wizard-next-step"
              >
                下一步：AI 配置（可选）
              </SketchButton>
            </div>
          </>
        ) : (
          <>
            <SketchButton
              variant="quiet"
              onClick={() => {
                setSaveError(null);
                setStep(1);
              }}
              disabled={saving}
              data-testid="wizard-prev-step"
            >
              ← 上一步
            </SketchButton>
            <div style={{ display: 'flex', gap: '8px' }}>
              <SketchButton
                variant="quiet"
                onClick={() => void handleFinish(false)}
                disabled={saving}
                data-testid="wizard-skip-ai"
              >
                跳过 AI 配置
              </SketchButton>
              <SketchButton
                variant="primaryInk"
                onClick={() => void handleFinish(true)}
                disabled={saving}
                data-testid="wizard-complete"
              >
                {saving ? '保存中…' : '完成配置'}
              </SketchButton>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}

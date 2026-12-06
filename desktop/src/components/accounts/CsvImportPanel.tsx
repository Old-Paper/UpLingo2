import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  commitCsvImport,
  previewCsvImport,
  saveCsvMapping,
  type AccountCsvMappingDto,
  type AccountDto,
  type CsvImportPreview,
} from '../../api';
import { SketchButton, SketchCard, TabularNumber } from '../sketchbook';

const DATE_ALIASES = ['date', '日期', '统计日期', '快照日期', '时间'];
const FOLLOWERS_ALIASES = ['followers', '粉丝', '粉丝数', '粉丝总数', '累计粉丝数'];
const VIEWS_ALIASES = ['views', '播放', '播放量', '阅读', '阅读量'];
const LIKES_ALIASES = ['likes', '赞', '获赞', '点赞', '点赞数'];
const WORKS_ALIASES = ['works', '作品', '作品数', '视频数'];

function extractQuickHeaders(csvText: string): string[] {
  const firstLine = csvText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .find((l) => l.trim().length > 0);
  if (!firstLine) return [];
  const delim = !firstLine.includes(',') && firstLine.includes('\t') ? '\t' : ',';
  return firstLine
    .split(delim)
    .map((h) => h.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
}

function matchHeaderAlias(headers: string[], aliases: string[]): string {
  for (const h of headers) {
    const lower = h.toLowerCase();
    if (aliases.some((a) => lower === a || lower.includes(a))) {
      return h;
    }
  }
  return '';
}

export interface CsvImportPanelProps {
  account: AccountDto;
  savedMappings: AccountCsvMappingDto[];
  open: boolean;
  onClose: () => void;
  onImported: () => Promise<void>;
}

export function CsvImportPanel({
  account,
  savedMappings,
  open,
  onClose,
  onImported,
}: CsvImportPanelProps) {
  const fileInputId = useId();
  const textAreaId = useId();
  const mapDateId = useId();
  const mapFollowersId = useId();
  const mapViewsId = useId();
  const mapLikesId = useId();
  const mapWorksId = useId();

  const [fileName, setFileName] = useState('pasted.csv');
  const [csvText, setCsvText] = useState('');
  const [mappingName, setMappingName] = useState(`${account.platform}默认映射`);
  const [dateColumn, setDateColumn] = useState('');
  const [followersColumn, setFollowersColumn] = useState('');
  const [viewsColumn, setViewsColumn] = useState('');
  const [likesColumn, setLikesColumn] = useState('');
  const [worksColumn, setWorksColumn] = useState('');

  const [preview, setPreview] = useState<CsvImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const platformMappings = useMemo(
    () => savedMappings.filter((m) => m.platform === account.platform),
    [savedMappings, account.platform],
  );

  useEffect(() => {
    setMappingName(`${account.platform}默认映射`);
    setPreview(null);
    setErrorMsg(null);
    setOkMsg(null);
  }, [account.id, account.platform]);

  const detectedHeaders = useMemo(
    () => (preview?.headers.length ? preview.headers : extractQuickHeaders(csvText)),
    [csvText, preview],
  );

  // Auto-apply saved mapping or aliases when text changes
  useEffect(() => {
    if (detectedHeaders.length === 0) return;
    const saved = platformMappings[0];
    if (saved && detectedHeaders.includes(saved.dateColumn) && detectedHeaders.includes(saved.followersColumn)) {
      setDateColumn(saved.dateColumn);
      setFollowersColumn(saved.followersColumn);
      setViewsColumn(saved.viewsColumn && detectedHeaders.includes(saved.viewsColumn) ? saved.viewsColumn : '');
      setLikesColumn(saved.likesColumn && detectedHeaders.includes(saved.likesColumn) ? saved.likesColumn : '');
      setWorksColumn(saved.worksColumn && detectedHeaders.includes(saved.worksColumn) ? saved.worksColumn : '');
      return;
    }
    if (!dateColumn || !detectedHeaders.includes(dateColumn)) {
      setDateColumn(matchHeaderAlias(detectedHeaders, DATE_ALIASES) || detectedHeaders[0] || '');
    }
    if (!followersColumn || !detectedHeaders.includes(followersColumn)) {
      setFollowersColumn(
        matchHeaderAlias(detectedHeaders, FOLLOWERS_ALIASES) || detectedHeaders[1] || '',
      );
    }
    if (!viewsColumn) {
      setViewsColumn(matchHeaderAlias(detectedHeaders, VIEWS_ALIASES));
    }
    if (!likesColumn) {
      setLikesColumn(matchHeaderAlias(detectedHeaders, LIKES_ALIASES));
    }
    if (!worksColumn) {
      setWorksColumn(matchHeaderAlias(detectedHeaders, WORKS_ALIASES));
    }
  }, [detectedHeaders, platformMappings]);

  if (!open) {
    return null;
  }

  const currentMapping: AccountCsvMappingDto = {
    name: mappingName.trim() || `${account.platform}默认映射`,
    platform: account.platform,
    dateColumn,
    followersColumn,
    viewsColumn,
    likesColumn,
    worksColumn,
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setOkMsg(null);
    setPreview(null);
    setFileName(file.name);
    const text = await file.text();
    setCsvText(text);
  };

  const handlePreview = async () => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setErrorMsg(null);
    setOkMsg(null);
    setBusy(true);
    try {
      const res = await previewCsvImport({
        csvText,
        accountId: account.id,
        mapping: currentMapping,
      });
      setPreview(res);
    } catch (err) {
      setPreview(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleSaveMapping = async () => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setErrorMsg(null);
    setOkMsg(null);
    setBusy(true);
    try {
      await saveCsvMapping(currentMapping);
      setOkMsg(`已保存「${currentMapping.name}」列映射模板`);
      await onImported();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setErrorMsg(null);
    setOkMsg(null);
    setBusy(true);
    try {
      const res = await commitCsvImport({
        csvText,
        accountId: account.id,
        mapping: currentMapping,
        fileName: fileName || 'pasted.csv',
      });
      setPreview(null);
      setCsvText('');
      setOkMsg(`成功导入 ${res.importedCount} 条快照`);
      await onImported();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const applySavedTemplate = (tpl: AccountCsvMappingDto) => {
    setMappingName(tpl.name);
    setDateColumn(tpl.dateColumn);
    setFollowersColumn(tpl.followersColumn);
    setViewsColumn(tpl.viewsColumn ?? '');
    setLikesColumn(tpl.likesColumn ?? '');
    setWorksColumn(tpl.worksColumn ?? '');
    setPreview(null);
  };

  return (
    <SketchCard
      variant="raised"
      style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
      data-testid="csv-import-panel"
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 600 }}>
            CSV / TSV 批量导入（{account.platform} · {account.displayName}）
          </h3>
          <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
            支持逗号分隔或制表符 TSV，数字列支持 万/w/千/k。
          </p>
        </div>
        <SketchButton variant="quiet" size="sm" onClick={onClose}>
          收起
        </SketchButton>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
        <label htmlFor={fileInputId} className="sketch-field-label" style={{ cursor: 'pointer' }}>
          选择文件（.csv / .tsv / .txt）：
        </label>
        <input
          id={fileInputId}
          type="file"
          accept=".csv,.tsv,.txt"
          onChange={(e) => void handleFileChange(e)}
          data-testid="csv-file-input"
        />
        {platformMappings.length > 0 ? (
          <select
            className="sketch-select"
            aria-label="套用已保存列映射模板"
            value=""
            onChange={(e) => {
              const tpl = platformMappings.find((m) => m.name === e.target.value);
              if (tpl) applySavedTemplate(tpl);
            }}
          >
            <option value="">套用已保存模板…</option>
            {platformMappings.map((m) => (
              <option key={m.name} value={m.name}>
                {m.name}
              </option>
            ))}
          </select>
        ) : null}
      </div>

      <div className="sketch-field">
        <label htmlFor={textAreaId} className="sketch-field-label">
          或直接粘贴 CSV / TSV 文本
        </label>
        <textarea
          id={textAreaId}
          rows={4}
          className="sketch-input sketch-mono"
          style={{ resize: 'vertical' }}
          value={csvText}
          onChange={(e) => {
            setCsvText(e.target.value);
            setPreview(null);
          }}
          placeholder={'日期,粉丝,播放,获赞,作品\n2026-11-25,1.2万,8.5万,600,12'}
          data-testid="csv-textarea"
        />
      </div>

      {detectedHeaders.length > 0 ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: '8px',
          }}
        >
          {(
            [
              { id: mapDateId, label: '日期列 *', value: dateColumn, set: setDateColumn, testId: 'csv-map-date', empty: '请选择…' },
              { id: mapFollowersId, label: '粉丝数列 *', value: followersColumn, set: setFollowersColumn, testId: 'csv-map-followers', empty: '请选择…' },
              { id: mapViewsId, label: '播放列', value: viewsColumn, set: setViewsColumn, testId: 'csv-map-views', empty: '不映射' },
              { id: mapLikesId, label: '获赞列', value: likesColumn, set: setLikesColumn, testId: 'csv-map-likes', empty: '不映射' },
              { id: mapWorksId, label: '作品数列', value: worksColumn, set: setWorksColumn, testId: 'csv-map-works', empty: '不映射' },
            ] as const
          ).map((field) => (
            <div key={field.testId} className="sketch-field">
              <label className="sketch-field-label" htmlFor={field.id}>
                {field.label}
              </label>
              <select
                id={field.id}
                className="sketch-select"
                value={field.value}
                onChange={(e) => {
                  field.set(e.target.value);
                  setPreview(null);
                }}
                data-testid={field.testId}
              >
                <option value="">{field.empty}</option>
                {detectedHeaders.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
        <SketchButton
          variant="quiet"
          size="sm"
          onClick={() => void handlePreview()}
          disabled={busy || !csvText.trim()}
          data-testid="csv-preview-btn"
        >
          预览解析
        </SketchButton>
        <SketchButton
          variant="quiet"
          size="sm"
          onClick={() => void handleSaveMapping()}
          disabled={busy || !dateColumn || !followersColumn}
          data-testid="csv-save-mapping-btn"
        >
          保存映射模板
        </SketchButton>
        {preview ? (
          <SketchButton
            variant="quiet"
            size="sm"
            onClick={() => void handleCommit()}
            disabled={busy || preview.willInsertCount + preview.willOverwriteCount === 0}
            data-testid="csv-commit-btn"
          >
            确认导入 ({preview.validRows.length} 条)
          </SketchButton>
        ) : null}
      </div>

      {errorMsg ? (
        <div
          className="sketch-feedback sketch-feedback--error"
          role="alert"
          data-testid="csv-error-feedback"
        >
          {errorMsg}
        </div>
      ) : null}

      {okMsg ? (
        <div
          className="sketch-feedback sketch-feedback--ok"
          role="status"
          data-testid="csv-ok-feedback"
        >
          {okMsg}
        </div>
      ) : null}

      {preview ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }} data-testid="csv-preview-result">
          <div style={{ fontSize: '12px', color: 'var(--sketch-ink-muted)' }}>
            预览汇总：新增 <strong>{preview.willInsertCount}</strong> 天 · 覆盖{' '}
            <strong>{preview.willOverwriteCount}</strong> 天 · 异常跳过{' '}
            <strong>{preview.invalidRows.length}</strong> 行
          </div>

          {preview.validRows.length > 0 ? (
            <div className="sketch-table-wrapper">
              <table className="sketch-table">
                <thead>
                  <tr>
                    <th scope="col">行号</th>
                    <th scope="col">日期</th>
                    <th scope="col">粉丝</th>
                    <th scope="col">播放</th>
                    <th scope="col">获赞</th>
                    <th scope="col">作品</th>
                    <th scope="col">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.validRows.map((row) => (
                    <tr key={row.lineNumber}>
                      <td className="tabular-nums">{row.lineNumber}</td>
                      <td className="sketch-mono">{row.date}</td>
                      <td className="tabular-nums">
                        <TabularNumber value={row.followers} format="integer" />
                      </td>
                      <td className="tabular-nums">
                        <TabularNumber value={row.views} format="integer" />
                      </td>
                      <td className="tabular-nums">
                        <TabularNumber value={row.likes} format="integer" />
                      </td>
                      <td className="tabular-nums">
                        <TabularNumber value={row.works} format="integer" />
                      </td>
                      <td>{row.willOverwrite ? '~ 覆盖' : '+ 新增'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {preview.invalidRows.length > 0 ? (
            <div className="sketch-conflict-alert" data-testid="csv-invalid-rows">
              {preview.invalidRows.map((inv) => (
                <div key={inv.lineNumber}>
                  第 {inv.lineNumber} 行异常：{inv.reason}（{inv.rawSummary}）
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </SketchCard>
  );
}

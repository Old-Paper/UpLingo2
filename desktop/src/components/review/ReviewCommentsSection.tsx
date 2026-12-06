import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualList } from '../../hooks/useVirtualList';
import {
  analyzeWorkCommentsLocal,
  createPublishSchedule,
  loadWorkComments,
  saveWorkComments,
  summarizeWorkCommentsAi,
  type AiCommentInsight,
  type LocalCommentInsights,
  type WorkComment,
  type WorkCommentFile,
} from '../../api';
import { getLocalTodayDay } from '../../domain/followerTrends';
import { useOptionalWorkspace } from '../../state/workspace';
import { KeySetupPrompt, SketchButton, SketchCard } from '../sketchbook';
import { COMMENT_SUPPORTED_PLATFORMS, type ReviewWorkItem } from '../../domain/workReview';

export interface ReviewCommentsSectionProps {
  work: ReviewWorkItem;
  aiConfigured: boolean;
  onFillImprovement: (snippet: string) => void;
}

const COLLAPSED_COUNT = 8;
const MAX_SHOWN_ROWS = 5000;
const MAX_REPLIES_PER_COMMENT = 3;

export function ReviewCommentsSection({
  work,
  aiConfigured,
  onFillImprovement,
}: ReviewCommentsSectionProps) {
  const supported = COMMENT_SUPPORTED_PLATFORMS.has(work.platform);
  const optionalWs = useOptionalWorkspace();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [commentFile, setCommentFile] = useState<WorkCommentFile | null>(null);
  const [insights, setInsights] = useState<LocalCommentInsights | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [aiInsight, setAiInsight] = useState<AiCommentInsight | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [needsAiKeyError, setNeedsAiKeyError] = useState(false);
  const [addedPoolKeys, setAddedPoolKeys] = useState<Record<string, boolean>>({});
  const [addingPoolKey, setAddingPoolKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setCommentFile(null);
    setInsights(null);
    setAiInsight(null);
    setExpanded(false);
    setErrorMsg(null);
    setNeedsAiKeyError(false);
    setAddedPoolKeys({});
    setAddingPoolKey(null);

    if (!supported) {
      return;
    }

    setLoading(true);
    void loadWorkComments(work.accountId, work.rawWorkId)
      .then((res) => {
        if (!active) return;
        setCommentFile(res.file);
        setInsights(res.insights);
        setAiInsight(res.file?.aiInsight ?? null);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [work.accountId, work.rawWorkId, supported]);

  const sortedComments = useMemo<WorkComment[]>(() => {
    const raw = commentFile?.comments ?? [];
    return [...raw].sort((a, b) => {
      const la = a.likes ?? 0;
      const lb = b.likes ?? 0;
      if (lb !== la) return lb - la;
      return (b.time ?? '').localeCompare(a.time ?? '');
    });
  }, [commentFile]);

  const displayedComments = useMemo(() => {
    const limit = expanded ? MAX_SHOWN_ROWS : COLLAPSED_COUNT;
    return sortedComments.slice(0, limit);
  }, [sortedComments, expanded]);

  const shouldVirtualizeComments = expanded && displayedComments.length > 60;
  const commentVirtual = useVirtualList({
    count: displayedComments.length,
    estimateItemHeight: 108,
    overscan: 6,
    enabled: shouldVirtualizeComments,
    fallbackViewportHeight: 560,
  });

  const handleImportJson = async (file: File | null | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<WorkCommentFile> | WorkComment[];
      const comments = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.comments)
          ? parsed.comments
          : null;
      if (!comments) {
        throw new Error('JSON 格式不支持：需要评论数组或含 comments 字段的对象。');
      }
      const nextFile: WorkCommentFile = {
        platform: work.platform,
        accountId: work.accountId,
        workId: work.rawWorkId,
        fetchedAt: new Date().toISOString(),
        total: comments.length,
        comments,
      };
      const res = await saveWorkComments(nextFile);
      setCommentFile(res.file);
      setInsights(res.insights);
      setAiInsight(res.file?.aiInsight ?? null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRefreshLocalAnalysis = async () => {
    setErrorMsg(null);
    try {
      const res = await analyzeWorkCommentsLocal(work.accountId, work.rawWorkId, 12, 8);
      setInsights(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunAiSummary = async () => {
    setErrorMsg(null);
    setNeedsAiKeyError(false);
    setAiLoading(true);
    try {
      const res = await summarizeWorkCommentsAi(
        work.accountId,
        work.rawWorkId,
        work.title,
        work.platform,
      );
      setAiInsight(res);
      setCommentFile((prev) => (prev ? { ...prev, aiInsight: res } : prev));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('密钥') || msg.includes('API Key') || msg.includes('NotConfigured')) {
        setNeedsAiKeyError(true);
      }
      setErrorMsg(msg);
    } finally {
      setAiLoading(false);
    }
  };

  const handleFillAiIntoImprovements = () => {
    if (!aiInsight) return;
    const lines = [`【AI 评论洞察】${aiInsight.nextImprovement}`];
    if (aiInsight.topicIdeas.length > 0) {
      lines.push(`下期选题参考：${aiInsight.topicIdeas.join('、')}`);
    }
    onFillImprovement(lines.join('\n'));
  };

  return (
    <SketchCard variant="raised" data-testid="review-comments-section">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="wb-toolbar-row">
          <strong style={{ fontSize: 'var(--text-section-title)' }}>
            观众评论与洞察
            {commentFile ? `（${sortedComments.length} 条）` : ''}
          </strong>
          {supported ? (
            <div className="wb-inline-actions">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                data-testid="review-comments-import-input"
                onChange={(e) => {
                  void handleImportJson(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <SketchButton
                variant="quiet"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                data-testid="review-comments-import-btn"
              >
                导入评论 JSON
              </SketchButton>
              {commentFile && sortedComments.length > 0 ? (
                <>
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    onClick={() => void handleRefreshLocalAnalysis()}
                  >
                    本地词频分析
                  </SketchButton>
                  <SketchButton
                    variant={aiInsight ? 'quiet' : 'primaryInk'}
                    size="sm"
                    disabled={aiLoading}
                    onClick={() => void handleRunAiSummary()}
                    data-testid="review-comments-ai-btn"
                  >
                    {aiLoading
                      ? '总结中…'
                      : aiInsight
                        ? '重新 AI 总结'
                        : 'AI 总结评论洞察'}
                  </SketchButton>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        {!supported ? (
          <p style={{ margin: 0, fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}>
            {work.platform} 暂不支持评论区分析，目前支持 B站、抖音、小红书、YouTube。
          </p>
        ) : loading ? (
          <p style={{ margin: 0, fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}>
            正在加载评论…
          </p>
        ) : (
          <>
            {errorMsg ? (
              <div className="sketch-feedback sketch-feedback--error" role="alert">
                {errorMsg}
              </div>
            ) : null}

            {!commentFile || sortedComments.length === 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <p
                  style={{ margin: 0, fontSize: 'var(--text-secondary)', color: 'var(--sketch-ink-muted)' }}
                  data-testid="review-comments-empty"
                >
                  还没拉取评论。可通过浏览器助手采集或导入评论 JSON 文件后分析观众反馈。
                </p>
              </div>
            ) : (
              <>
                {!aiConfigured || needsAiKeyError ? (
                  <KeySetupPrompt
                    kind="ai"
                    variant="inline"
                    description="配置 DeepSeek / OpenAI-Compatible 密钥后可使用 AI 评论洞察。"
                    testId="review-ai-key-prompt"
                  />
                ) : null}

            {insights && insights.total >= 5 ? (
              <SketchCard variant="subtle" data-testid="review-comments-local-insights">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: 'var(--text-secondary)', fontWeight: 600 }}>
                    {insights.summary}
                  </span>
                  {insights.keywords.length > 0 ? (
                    <div className="sketch-chip-row">
                      <span style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}>
                        常提到：
                      </span>
                      {insights.keywords.slice(0, 8).map((kw) => (
                        <span key={kw.word} className="sketch-chip tabular-nums">
                          {kw.word} ({kw.count})
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {insights.questions.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}>
                        高赞提问：
                      </span>
                      {insights.questions.slice(0, 3).map((q, idx) => {
                        const poolKey = `q:${idx}:${q.text}`;
                        const isAdded = Boolean(addedPoolKeys[poolKey]);
                        return (
                          <div
                            key={idx}
                            className="wb-toolbar-row"
                            style={{ gap: 8, alignItems: 'center' }}
                          >
                            <span
                              style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink)', minWidth: 0 }}
                            >
                              · {q.text}（{q.likes} 赞）
                            </span>
                            <SketchButton
                              variant="inline"
                              size="sm"
                              disabled={isAdded || addingPoolKey === poolKey}
                              onClick={async () => {
                                setAddingPoolKey(poolKey);
                                setErrorMsg(null);
                                try {
                                  const cleanTitle = q.text.replace(/[？?！!]+$/g, '').trim() || q.text.trim();
                                  await createPublishSchedule({
                                    title: cleanTitle.slice(0, 48),
                                    brand: work.brand,
                                    platforms: [work.platform],
                                    scheduledDay: getLocalTodayDay(),
                                    status: '待写稿',
                                    notes: `【来自作品《${work.title}》高赞追问（${q.likes} 赞）】\n${q.text}`,
                                    originType: 'commentQuestion',
                                    triageState: 'inbox',
                                    hookArchetype: '痛点提问',
                                  });
                                  await optionalWs?.refreshSnapshot();
                                  setAddedPoolKeys((prev) => ({ ...prev, [poolKey]: true }));
                                } catch (err) {
                                  setErrorMsg(err instanceof Error ? err.message : String(err));
                                } finally {
                                  setAddingPoolKey(null);
                                }
                              }}
                              data-testid={`review-question-to-pool-btn-${idx}`}
                            >
                              {isAdded ? '已收入 ✓' : '+ 收入选题池'}
                            </SketchButton>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </SketchCard>
            ) : null}

            {aiInsight ? (
              <SketchCard variant="subtle" data-testid="review-comments-ai-card">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="wb-toolbar-row">
                    <strong style={{ fontSize: 'var(--text-secondary)' }}>
                      AI 评论洞察（已分析 {aiInsight.analyzedCommentCount} 条，自动脱敏）
                    </strong>
                    <SketchButton
                      variant="quiet"
                      size="sm"
                      onClick={handleFillAiIntoImprovements}
                      data-testid="review-ai-fill-btn"
                    >
                      一键填入「下次怎么改」
                    </SketchButton>
                  </div>
                  <div style={{ fontSize: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {aiInsight.praisePoints.length > 0 ? (
                      <div>观众喜欢：{aiInsight.praisePoints.join('；')}</div>
                    ) : null}
                    {aiInsight.painPoints.length > 0 ? (
                      <div>主要槽点：{aiInsight.painPoints.join('；')}</div>
                    ) : null}
                    {aiInsight.topicIdeas.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <span>选题延伸：</span>
                        {aiInsight.topicIdeas.map((idea, idx) => {
                          const poolKey = `ai:${idx}:${idea}`;
                          const isAdded = Boolean(addedPoolKeys[poolKey]);
                          return (
                            <div
                              key={idx}
                              className="wb-toolbar-row"
                              style={{ gap: 8, alignItems: 'center' }}
                            >
                              <span style={{ minWidth: 0 }}>· {idea}</span>
                              <SketchButton
                                variant="inline"
                                size="sm"
                                disabled={isAdded || addingPoolKey === poolKey}
                                onClick={async () => {
                                  setAddingPoolKey(poolKey);
                                  setErrorMsg(null);
                                  try {
                                    await createPublishSchedule({
                                      title: idea.trim().slice(0, 48),
                                      brand: work.brand,
                                      platforms: [work.platform],
                                      scheduledDay: getLocalTodayDay(),
                                      status: '待写稿',
                                      notes: `【来自作品《${work.title}》AI 评论选题延伸】\n${idea}`,
                                      originType: 'commentQuestion',
                                      triageState: 'inbox',
                                    });
                                    await optionalWs?.refreshSnapshot();
                                    setAddedPoolKeys((prev) => ({ ...prev, [poolKey]: true }));
                                  } catch (err) {
                                    setErrorMsg(err instanceof Error ? err.message : String(err));
                                  } finally {
                                    setAddingPoolKey(null);
                                  }
                                }}
                                data-testid={`review-ai-topic-to-pool-btn-${idx}`}
                              >
                                {isAdded ? '已收入 ✓' : '+ 收入选题池'}
                              </SketchButton>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                    <div>
                      <strong>下条建议：</strong>
                      {aiInsight.nextImprovement}
                    </div>
                  </div>
                </div>
              </SketchCard>
            ) : null}

            {commentVirtual.enabled ? (
              <div
                ref={commentVirtual.containerRef}
                onScroll={commentVirtual.handleScroll}
                className="sketch-scrollable"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  maxHeight: 560,
                  overflowY: 'auto',
                }}
                data-testid="review-comments-list"
                data-virtualized="true"
              >
                {commentVirtual.paddingTop > 0 ? (
                  <div style={{ height: commentVirtual.paddingTop, flexShrink: 0 }} aria-hidden="true" />
                ) : null}
                {displayedComments
                  .slice(commentVirtual.startIndex, commentVirtual.endIndex + 1)
                  .map((c) => (
                    <div key={c.id} className="wb-comment-card">
                      <div className="wb-toolbar-row" style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}>
                        <span>{c.author || '匿名观众'}</span>
                        <span className="tabular-nums">
                          {c.likes ? `${c.likes} 赞` : ''}
                          {c.timeText ? ` · ${c.timeText}` : ''}
                        </span>
                      </div>
                      <div style={{ fontSize: 'var(--text-secondary)', lineHeight: 1.5 }}>{c.text}</div>
                      {c.replies && c.replies.length > 0 ? (
                        <div className="wb-comment-replies">
                          {c.replies.slice(0, MAX_REPLIES_PER_COMMENT).map((r) => (
                            <div key={r.id}>
                              <strong>{r.author || '回复'}：</strong>
                              {r.text}
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                {commentVirtual.paddingBottom > 0 ? (
                  <div style={{ height: commentVirtual.paddingBottom, flexShrink: 0 }} aria-hidden="true" />
                ) : null}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="review-comments-list">
                {displayedComments.map((c) => (
                  <div key={c.id} className="wb-comment-card">
                    <div className="wb-toolbar-row" style={{ fontSize: 'var(--text-caption)', color: 'var(--sketch-ink-muted)' }}>
                      <span>{c.author || '匿名观众'}</span>
                      <span className="tabular-nums">
                        {c.likes ? `${c.likes} 赞` : ''}
                        {c.timeText ? ` · ${c.timeText}` : ''}
                      </span>
                    </div>
                    <div style={{ fontSize: 'var(--text-secondary)', lineHeight: 1.5 }}>{c.text}</div>
                    {c.replies && c.replies.length > 0 ? (
                      <div className="wb-comment-replies">
                        {c.replies.slice(0, MAX_REPLIES_PER_COMMENT).map((r) => (
                          <div key={r.id}>
                            <strong>{r.author || '回复'}：</strong>
                            {r.text}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}

                {!expanded && sortedComments.length > COLLAPSED_COUNT ? (
                  <SketchButton
                    variant="quiet"
                    size="sm"
                    onClick={() => setExpanded(true)}
                    data-testid="review-comments-expand-btn"
                  >
                    展开全部 {Math.min(sortedComments.length, MAX_SHOWN_ROWS)} 条和楼中楼
                  </SketchButton>
                ) : null}
              </div>
            )}
          </>
            )}
          </>
        )}
      </div>
    </SketchCard>
  );
}

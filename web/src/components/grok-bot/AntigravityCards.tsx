import { useState } from "react";
import type {
  TranscriptApprovalEntry,
  TranscriptToolCallEntry,
} from "../../lib/grok-bot/types";
import { useOptionalGrokBotActions } from "../../lib/grok-bot/store";
import { CardBadge } from "../CardBadge";

export function ToolCallCard({ entry }: { entry: TranscriptToolCallEntry }) {
  const [expanded, setExpanded] = useState(false);

  const tone =
    entry.status === "completed"
      ? "success"
      : entry.status === "failed" || entry.status === "denied"
        ? "warning"
        : "accent";

  const label =
    entry.status === "completed"
      ? "Done"
      : entry.status === "failed"
        ? "Failed"
        : entry.status === "denied"
          ? "Denied"
          : entry.status === "pending"
            ? "Pending"
            : "Running";

  const hasDetail = Boolean(entry.inputSummary || entry.output);

  return (
    <div className="baby-grok-bot-card" data-tool-call-id={entry.toolCallId}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-[13px] text-[color:var(--cursor-text-primary)]">
            {entry.title}
          </p>
          {entry.toolKind ? (
            <p className="text-[11px] text-[color:var(--cursor-text-tertiary)]">
              {entry.toolKind}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <CardBadge
            label={label}
            spinner={entry.status === "running" || entry.status === "pending"}
            tone={tone}
          />
          {hasDetail ? (
            <button
              className="text-[11px] font-medium text-[color:var(--cursor-text-secondary)] hover:text-[color:var(--cursor-text-primary)]"
              onClick={() => setExpanded((prev) => !prev)}
              type="button"
            >
              {expanded ? "Hide" : "Details"}
            </button>
          ) : null}
        </div>
      </div>

      {expanded && hasDetail ? (
        <div className="mt-2 space-y-1.5 border-t border-[var(--grok-bot-border-default)] pt-2 text-[11px]">
          {entry.inputSummary ? (
            <pre className="max-h-32 overflow-auto rounded-lg bg-[var(--grok-bot-bg-tertiary)] p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
              {entry.inputSummary}
            </pre>
          ) : null}
          {entry.output ? (
            <pre className="max-h-40 overflow-auto rounded-lg bg-[var(--grok-bot-bg-tertiary)] p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
              {entry.output}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ApprovalCard({ entry }: { entry: TranscriptApprovalEntry }) {
  const actions = useOptionalGrokBotActions();
  const [submitting, setSubmitting] = useState(false);

  const choose = async (payload: { optionId?: string; cancelled?: boolean }) => {
    if (!actions || submitting || entry.decision) return;
    setSubmitting(true);
    try {
      await actions.resolveApproval(entry.approvalId, entry.id, payload);
    } finally {
      setSubmitting(false);
    }
  };

  const settled = entry.decision !== null;

  return (
    <div
      className="baby-grok-bot-card"
      data-approval-id={entry.approvalId}
      data-settled={settled || undefined}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-[13px] text-[color:var(--cursor-text-primary)]">
            {entry.toolTitle}
          </p>
          {entry.toolDetail ? (
            <pre className="mt-1.5 max-h-32 overflow-auto rounded-lg bg-[var(--grok-bot-bg-tertiary)] p-2 font-mono text-[11px] whitespace-pre-wrap break-all text-[color:var(--cursor-text-secondary)]">
              {entry.toolDetail}
            </pre>
          ) : null}
        </div>
        <CardBadge
          label={
            !entry.decision
              ? "Approval needed"
              : entry.decision.outcome === "selected"
                ? entry.decision.label
                : "Denied"
          }
          spinner={!entry.decision}
          tone={
            !entry.decision
              ? "warning"
              : entry.decision.outcome === "selected"
                ? "success"
                : "muted"
          }
        />
      </div>

      {!settled ? (
        <div className="baby-grok-bot-approval-actions mt-3 flex flex-wrap gap-2">
          {entry.options.map((opt, idx) => (
            <button
              className="baby-grok-bot-card-action"
              data-variant={idx === 0 ? "primary" : undefined}
              disabled={submitting}
              key={opt.optionId}
              onClick={() => void choose({ optionId: opt.optionId })}
              type="button"
            >
              {opt.name}
            </button>
          ))}
          <button
            className="baby-grok-bot-card-action"
            disabled={submitting}
            onClick={() => void choose({ cancelled: true })}
            type="button"
          >
            Deny
          </button>
        </div>
      ) : null}
    </div>
  );
}

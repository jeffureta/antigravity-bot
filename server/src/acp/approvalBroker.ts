import crypto from "node:crypto";
import type {
  ApprovalDecision,
  ApprovalOption,
  PendingApproval,
} from "../../../shared/types.js";

interface PendingEntry {
  record: PendingApproval;
  resolve: (outcome: ApprovalDecision) => void;
}

export class ApprovalBroker {
  private readonly pending = new Map<string, PendingEntry>();

  public register(input: {
    botId: string;
    entryId: string;
    toolTitle: string;
    toolDetail?: string;
    options: ApprovalOption[];
  }): { approvalId: string; record: PendingApproval; promise: Promise<ApprovalDecision> } {
    const approvalId = `apr-${crypto.randomUUID()}`;
    const record: PendingApproval = {
      approvalId,
      botId: input.botId,
      entryId: input.entryId,
      toolTitle: input.toolTitle,
      toolDetail: input.toolDetail,
      options: input.options,
      createdAt: Date.now(),
    };

    let resolveFn!: (decision: ApprovalDecision) => void;
    const promise = new Promise<ApprovalDecision>((resolve) => {
      resolveFn = resolve;
    });

    this.pending.set(approvalId, { record, resolve: resolveFn });
    return { approvalId, record, promise };
  }

  public getPendingForBot(botId: string): PendingApproval[] {
    const out: PendingApproval[] = [];
    for (const item of this.pending.values()) {
      if (item.record.botId === botId) {
        out.push(item.record);
      }
    }
    return out;
  }

  public resolveApproval(
    approvalId: string,
    input: { optionId?: string; cancelled?: boolean },
  ): { record: PendingApproval; decision: ApprovalDecision } | null {
    const item = this.pending.get(approvalId);
    if (!item) return null;

    this.pending.delete(approvalId);

    let decision: ApprovalDecision;
    if (input.cancelled || !input.optionId) {
      decision = { outcome: "cancelled" };
    } else {
      const matched = item.record.options.find((opt) => opt.optionId === input.optionId);
      decision = matched
        ? { outcome: "selected", optionId: matched.optionId, label: matched.name }
        : { outcome: "cancelled" };
    }

    item.resolve(decision);
    return { record: item.record, decision };
  }

  public cancelAllForBot(botId: string): PendingApproval[] {
    const cancelled: PendingApproval[] = [];
    for (const [id, item] of this.pending.entries()) {
      if (item.record.botId === botId) {
        this.pending.delete(id);
        item.resolve({ outcome: "cancelled" });
        cancelled.push(item.record);
      }
    }
    return cancelled;
  }
}

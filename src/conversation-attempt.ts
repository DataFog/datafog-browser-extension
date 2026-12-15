/**
 * Trusted host contract for a newly allocated marker. Never construct from a
 * page message. No provider supplies these proofs yet. Keep this module out
 * of the production bundle until the prerequisites in docs/scoped.md hold.
 */
import type { WorkspaceVaultPlan } from "@datafog/core-fogvault-browser";
import type {
  Workspace,
  WorkspaceSendIntent,
  WorkspaceOperation,
  WorkspaceConversationInput,
} from "@datafog/wasm";
import { HOSTS } from "./site";
type Owner = Pick<
  Workspace,
  "conversationForSite" | "restoreReportInConversation" | "sendIntentStatus"
> & {
  readonly closed: boolean;
  prepareConversationSend(
    inputs: readonly WorkspaceConversationInput[],
    op: WorkspaceOperation,
  ): WorkspaceVaultPlan;
  prepareObservedSend(
    ...args: Parameters<Workspace["prepareObservedSend"]>
  ): WorkspaceVaultPlan;
  prepareDefinitelyNotSent(
    ...args: Parameters<Workspace["prepareDefinitelyNotSent"]>
  ): WorkspaceVaultPlan;
  commit(
    plan: WorkspaceVaultPlan,
    approval: { approved: true },
  ): Promise<unknown>;
};
interface Target {
  provider: string;
  /** Opaque host-derived digests, never raw account IDs or URLs. */
  account: string;
  thread: string | null;
  documentId: string;
}
interface Observation extends Target {
  attemptId: string;
  text: string;
  outcome: "delivered" | "definitely_not_sent";
}
function site(target: Target) {
  if (
    !HOSTS.includes(target.provider) ||
    !/^[a-f0-9]{64}$/.test(target.account) ||
    !target.documentId ||
    !target.thread ||
    !/^[a-f0-9]{64}$/.test(target.thread)
  )
    throw new Error("unverified_conversation");
  return target.account + "." + target.thread;
}
function operation() {
  return {
    id: crypto.getRandomValues(new Uint8Array(16)),
    occurredAtMs: Date.now(),
  };
}
/** Fresh insertion only. Only the trusted, serialized approval path may
 * own this capability. Copy, legacy and reused markers get no capability. */
export class ConversationAttempt {
  readonly attemptId = crypto.randomUUID();
  readonly #id = operation().id;
  #intent?: WorkspaceSendIntent;
  #state: "inserted" | "preparing" | "pending" | "resolving" | "resolved" =
    "inserted";
  readonly #target: Target;
  constructor(
    private owner: Owner,
    target: Target,
    private approvedText: string,
  ) {
    this.#target = { ...target };
  }
  private matches(target: Target, text: string) {
    return (
      !this.owner.closed &&
      this.#target.provider === target.provider &&
      this.#target.account === target.account &&
      this.#target.documentId === target.documentId &&
      this.#target.thread === target.thread &&
      text === this.approvedText
    );
  }
  async begin(target: Target, text: string) {
    if (
      this.#state !== "inserted" ||
      !this.matches(target, text) ||
      !target.thread
    )
      throw new Error("unverified_conversation");
    const siteId = site(target);
    this.#state = "preparing";
    const plan = this.owner.prepareConversationSend(
      [
        {
          input: { text, scannerFindings: [], userSelections: [] },
          conversation: {
            id: this.#id,
            surface: target.provider,
            siteId,
            siteIdByteBudget: siteId.length,
          },
        },
      ],
      operation(),
    );
    const intents = plan.sendIntents();
    if (intents.length !== 1 || plan.preview().text !== text) {
      plan.discard();
      throw new Error("changed_draft");
    }
    await this.owner.commit(plan, { approved: true });
    this.#intent = intents[0];
    this.#state = "pending";
  }
  /** A timeout, DOM mutation or missing acknowledgment never calls this method. */
  async resolve(observation: Observation) {
    if (
      this.#state !== "pending" ||
      !this.#intent ||
      observation.attemptId !== this.attemptId ||
      !this.matches(observation, observation.text) ||
      this.owner.sendIntentStatus(this.#intent) !== "pending" ||
      !["delivered", "definitely_not_sent"].includes(observation.outcome)
    )
      throw new Error("unverified_delivery");
    this.#state = "resolving";
    const plan =
      observation.outcome === "delivered"
        ? this.owner.prepareObservedSend(
            this.#intent,
            this.#id,
            observation.provider,
            site(observation),
            operation(),
          )
        : this.owner.prepareDefinitelyNotSent(
            this.#intent,
            this.#id,
            operation(),
          );
    await this.owner.commit(plan, { approved: true });
    this.approvedText = "";
    this.#state = "resolved";
  }
}
/** Synchronous point-of-use lookup. Fail closed on partial reports too. */
export function restoreScoped(owner: Owner, target: Target, text: string) {
  if (owner.closed) throw new Error("vault_locked");
  const logicalId = owner.conversationForSite(target.provider, site(target));
  const report = owner.restoreReportInConversation(text, logicalId);
  if (report.issues.length || report.text === null)
    throw new Error("unverified_conversation");
  return report.text;
}

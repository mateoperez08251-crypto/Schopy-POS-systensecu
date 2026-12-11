import type {
  BestEffortEffect,
  CheckoutPlan,
  MutationPlan,
  NcfError,
  NcfKind,
  NcfSequences,
  PlanContext,
  Result,
  SaleCommitError,
  SaleRecord,
  SaleWarning,
} from './types';

export interface NcfSequencePort {
  readSequences(): Promise<Result<NcfSequences, NcfError>>;
  updateSequences(patch: Partial<NcfSequences>): Promise<Result<NcfSequences, NcfError>>;
  allocateNext(kind: NcfKind): Promise<Result<string, NcfError>>;
}

export interface CommitExecutionResult {
  sale: SaleRecord;
  warnings: SaleWarning[];
}

export interface SaleCommitPort {
  commitCheckout(plan: CheckoutPlan): Promise<Result<CommitExecutionResult, NcfError | SaleCommitError>>;
  commitMutation(plan: MutationPlan): Promise<Result<CommitExecutionResult, SaleCommitError>>;
}

export interface PostCommitEffectsPort {
  runBestEffort(effects: readonly BestEffortEffect[]): Promise<SaleWarning[]>;
}

export interface ClockAndIdPort {
  nextPlanContext(explicitDate?: string): PlanContext;
}

export interface SalePorts {
  ncf: NcfSequencePort;
  commit: SaleCommitPort;
  effects: PostCommitEffectsPort;
  clock: ClockAndIdPort;
}


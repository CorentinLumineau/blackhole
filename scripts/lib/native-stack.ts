// Single seam barrel for GitHub native stacked PRs (ADR-078, issue #1626).
// Implementation is decomposed into cohesive submodules under `./native-stack/`.

export { guardNativeMember, type GuardVerdict, type NativeAction, type NativeStackRef } from './native-member-guard.ts';

export {
  classifyStackApiResponse,
  probeStackApi,
  readRecordedStackApi,
  useNativeStack,
  type ProbeStackApiOptions,
  type StackApiProbeFn,
  type StackApiProbeResult,
  type StackApiStatus,
} from './native-stack/probe.ts';

export {
  applyNativeStack,
  decideNativeStack,
  dissolveNativeStack,
  parentFromSnapshot,
  type ApplyNativeStackOptions,
  type ApplyResult,
  type DissolveNativeStackOptions,
  type DissolveResult,
  type DissolveStackCall,
  type NativeStackDecision,
  type NativeStackInput,
  type NativeStackParent,
  type StackCall,
} from './native-stack/mutate.ts';

export {
  decideMergeStacksTransport,
  merge_stacks,
  parseMergeAsyncPoll,
  type MergeAsyncCall,
  type MergeAsyncPollRow,
  type MergeStackMethod,
  type MergeStacksOptions,
  type MergeStacksResult,
  type MergeStacksVerdict,
} from './native-stack/merge-async.ts';

export {
  mapStackMergeAfter,
  mergeAfterFromStackNative,
  type MapStackMergeAfterOptions,
  type StackMergeAfterRow,
} from './native-stack/merge-after.ts';

import { checkImpact } from '../src/lib/workspace/project/proposal-impact.ts';
import { cleanLibraryReport } from './flexo-pin-review.mjs';

// Both the local inbox and its MCP client enforce the same one-pin contract.
// Keep named model details confined to the browser review.
export function checkProposal(value, ids) {
  return {
    report: cleanLibraryReport(value.report, ids),
    impact: checkImpact(value.impact),
  };
}

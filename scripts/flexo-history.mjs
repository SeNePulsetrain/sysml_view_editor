// Read only the parent chain of the verified import. History never issues
// write tickets or advances a checkpoint, even when a reversal is possible.
import assert from 'node:assert/strict';
import {
  maxTransferSteps,
  structureChange,
} from '../src/lib/workbench/entry/drawing-source.ts';
import {
  inverseSource,
  maxHistoryPages,
  validateHistory,
} from '../src/lib/workbench/entry/flexo-history.ts';
import { uuid } from './flexo-drawing.mjs';
import { DrawingError } from './flexo-errors.mjs';
import { readCommit, readCommitInfo } from './flexo-reader.mjs';
import { verifySuccessor } from './flexo-save-recovery.mjs';
import {
  checkedStructure,
  nextOriginals,
} from './flexo-structure-identity.mjs';
import { editableSource } from './flexo-transfer.mjs';
import { prepareStructure, verifyStructureChange } from './flexo-structure.mjs';

async function previous(config, after, seen) {
  const { project, branch, commit } = after;
  const item = await readCommitInfo(config, project, commit);
  const parent = uuid(item.previousCommit?.['@id']);
  verifySuccessor(item, after, commit, parent);
  assert.ok(!seen.has(parent.toLowerCase()), 'Repeated commit');
  seen.add(parent.toLowerCase());
  const snapshot = await readCommit(config, project, parent);
  const editable = editableSource(snapshot.elements);
  // Only append operations can increase membership. Recover earlier original
  // names by owner and order. The full forward replay below must prove them.
  const originalNames = nextOriginals(
    checkedStructure(after.editable),
    after.originalNames,
    checkedStructure(editable),
  );
  return {
    before: { ...snapshot, branch, editable, originalNames },
    created:
      typeof item.created === 'string' &&
      Number.isFinite(Date.parse(item.created))
        ? new Date(item.created).toISOString()
        : undefined,
  };
}

async function verifiedStep(before, after, converter) {
  const plan = await prepareStructure(before, after.editable, converter);
  const checked = await verifyStructureChange(before, plan, after);
  assert.deepEqual(checked.originalNames, after.originalNames);
  return {
    ...structureChange(before.editable, after.editable),
    commit: after.commit,
    parent: before.commit,
    element: plan.element,
    before: before.editable,
    after: after.editable,
  };
}

async function reversal(head, item, changes, converter) {
  const text = inverseSource(head.editable, item, changes);
  if (!text) return null;
  try {
    const plan = await prepareStructure(head, text, converter);
    return plan.element === item.element && plan.kind === item.kind
      ? text
      : null;
  } catch {
    // Keep a verified historical comparison available even if a reverse edit
    // cannot be independently checked against the current model.
    return null;
  }
}

async function verifyHead(config, target, saved, head) {
  config.signal.throwIfAborted();
  assert.ok(
    saved.version === 2 &&
      saved.commit === head.commit &&
      saved.project === head.project &&
      saved.branch === head.branch &&
      saved.editable === head.editable,
  );
  assert.deepEqual(await config.journal.load(), saved);
  assert.equal(await config.journal.pendingChange(), undefined);
  assert.deepEqual(await target.version(), {
    head: saved.commit,
    tag: saved.tag,
  });
  config.signal.throwIfAborted();
}

async function nextPage(config, saved, chain) {
  const { head, pages } = chain;
  const newer = pages.flatMap((page) => page.changes);
  const changes = [];
  const seen = new Set([
    head.commit.toLowerCase(),
    ...newer.map((item) => item.parent.toLowerCase()),
  ]);
  let after = chain.after;
  while (after.commit !== saved.seed && changes.length < maxTransferSteps) {
    config.signal.throwIfAborted();
    const { before, created } = await previous(config, after, seen);
    config.signal.throwIfAborted();
    const item = await verifiedStep(before, after, config.converter);
    config.signal.throwIfAborted();
    const revertText = await reversal(
      head,
      item,
      [...newer, ...changes],
      config.converter,
    );
    changes.push({ ...item, ...(created ? { created } : {}), revertText });
    after = before;
  }
  const more = after.commit !== saved.seed;
  if (!more) assert.equal(after.editable, saved.importText);
  const base = {
    project: head.project,
    branch: head.branch,
    commit: head.commit,
    text: head.editable,
  };
  const page = validateHistory({ ...base, changes, more }, base, pages);
  return { ...chain, after: more ? after : null, pages: [...pages, page] };
}

// Keep verified pages only for this drawing and exact in-memory head. Each
// request still checks the checkpoint, pending writes, branch and strong tag.
// A client can request page N only after the server verified the path to N.
export function historyReader(config, target) {
  let cache;
  return async function read(saved, head, signal, page = 1) {
    try {
      assert.ok(Number.isInteger(page) && page >= 1 && page <= maxHistoryPages);
      const options = {
        ...config,
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      };
      await verifyHead(options, target, saved, head);
      const chain =
        cache?.head === head && cache.saved === saved
          ? cache
          : { head, saved, after: head, pages: [] };
      if (page <= chain.pages.length)
        return structuredClone(chain.pages[page - 1]);
      assert.ok(page === chain.pages.length + 1 && chain.after);
      const next = await nextPage(options, saved, chain);
      await verifyHead(options, target, saved, head);
      // Overlapping reads should never discard a longer verified prefix.
      if (
        cache?.head !== head ||
        cache.saved !== saved ||
        cache.pages.length < page
      )
        cache = next;
      return structuredClone(next.pages[page - 1]);
    } catch {
      throw new DrawingError(
        409,
        'Could not verify the current history. Keep your local copy and reopen the branch.',
      );
    }
  };
}

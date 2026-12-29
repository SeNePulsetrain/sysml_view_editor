import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '$lib/ui/primitives/button';
import { Input } from '$lib/ui/primitives/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '$lib/ui/primitives/dialog';
import { validAlias } from './import-source';
import {
  confirmImport,
  expiredReview,
  ImportFailure,
  readImport,
  reviewImport,
  type ImportReview,
  type ImportSource,
} from './flexo-import-client';
import './FlexoImport.css';

type State =
  | { stage: 'closed' | 'reading' }
  | { stage: 'empty'; error?: string }
  | { stage: 'ready'; source: ImportSource; error?: string }
  | { stage: 'checking'; source: ImportSource }
  | {
      stage: 'checked' | 'creating';
      source: ImportSource;
      review: ImportReview;
    }
  | { stage: 'created' | 'uncertain' };

function message(error: unknown) {
  return error instanceof ImportFailure
    ? error.message
    : 'Could not verify the import. Check the file and try again.';
}

function useImport(busy: boolean) {
  const [state, setState] = useState<State>({ stage: 'closed' });
  const [alias, setAlias] = useState('');
  const pending = useRef<AbortController | null>(null);
  const writing = useRef(false);

  function cancel() {
    pending.current?.abort();
    pending.current = null;
  }
  useLayoutEffect(() => cancel, []);
  useEffect(() => {
    if (state.stage !== 'checked') return;
    const timeout = setTimeout(
      () => {
        setState((current) =>
          current === state
            ? { stage: 'ready', source: state.source, error: expiredReview }
            : current,
        );
      },
      Math.max(0, state.review.expires - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [state]);

  function toggle(open: boolean) {
    if (writing.current) return;
    cancel();
    setAlias('');
    setState({ stage: open ? 'empty' : 'closed' });
  }

  function editAlias(next: string) {
    if (writing.current) return;
    setAlias(next);
    if ('source' in state) {
      cancel();
      setState({ stage: 'ready', source: state.source });
    }
  }

  async function choose(files: FileList | null) {
    if (writing.current) return;
    cancel();
    const task = new AbortController();
    pending.current = task;
    setState({ stage: 'reading' });
    try {
      const source = await readImport(files);
      if (!task.signal.aborted) setState({ stage: 'ready', source });
    } catch (error) {
      if (!task.signal.aborted)
        setState({ stage: 'empty', error: message(error) });
    } finally {
      if (pending.current === task) pending.current = null;
    }
  }

  const canCheck = state.stage === 'ready' && validAlias(alias) && !busy;
  async function check() {
    if (!canCheck || pending.current || state.stage !== 'ready') return;
    const task = new AbortController();
    pending.current = task;
    const { source } = state;
    setState({ stage: 'checking', source });
    try {
      const review = await reviewImport(alias, source, task.signal);
      if (!task.signal.aborted) setState({ stage: 'checked', source, review });
    } catch (error) {
      if (!task.signal.aborted)
        setState({ stage: 'ready', source, error: message(error) });
    } finally {
      if (pending.current === task) pending.current = null;
    }
  }

  async function confirm() {
    if (
      busy ||
      state.stage !== 'checked' ||
      pending.current ||
      state.review.alias !== alias ||
      state.review.text !== state.source.text
    )
      return;
    const task = new AbortController();
    pending.current = task;
    writing.current = true;
    setState({ ...state, stage: 'creating' });
    try {
      await confirmImport(state.review, task.signal);
      if (!task.signal.aborted) setState({ stage: 'created' });
    } catch (error) {
      if (!task.signal.aborted)
        setState(
          error instanceof ImportFailure
            ? { stage: 'ready', source: state.source, error: error.message }
            : { stage: 'uncertain' },
        );
    } finally {
      writing.current = false;
      pending.current = null;
    }
  }

  return { state, alias, canCheck, toggle, choose, editAlias, check, confirm };
}

function Preview({ source, alias }: { source: ImportSource; alias: string }) {
  return (
    <section aria-label="Import preview" className="flexo-import-preview">
      <strong>Import preview{validAlias(alias) && ' · ' + alias}</strong>
      <p>
        {source.packageName} · Root {source.rootName}
      </p>
      <p>
        {source.definitions}{' '}
        {source.definitions === 1 ? 'definition' : 'definitions'} ·{' '}
        {source.parts} {source.parts === 1 ? 'part' : 'parts'} ·{' '}
        {source.attributes}{' '}
        {source.attributes === 1 ? 'attribute' : 'attributes'}
      </p>
      <pre tabIndex={0} aria-label="Formatted source">
        <code>{source.text}</code>
      </pre>
    </section>
  );
}

function ImportFields({
  session,
  busy,
}: {
  session: ReturnType<typeof useImport>;
  busy: boolean;
}) {
  const id = useId();
  const { state, alias, editAlias, choose, check, confirm, canCheck, toggle } =
    session;
  const creating = state.stage === 'creating';
  const disabled = busy || creating;
  const invalidAlias = !!alias && !validAlias(alias);
  return (
    <>
      <DialogDescription>
        <strong>Synthetic models only.</strong> The preview is local. Check with
        Flexo sends the alias and formatted source to the lab. Confirm import
        creates a new project.
      </DialogDescription>
      <label htmlFor={id + '-file'}>SysML file</label>
      <Input
        type="file"
        id={id + '-file'}
        accept=".sysml"
        disabled={disabled}
        aria-describedby={id + '-format'}
        onChange={(event) => void choose(event.currentTarget.files)}
      />
      <p id={id + '-format'}>
        One UTF-8 .sysml file up to 16 KiB. Spacing and line breaks are
        normalized. The file name stays on this device.
      </p>
      <label htmlFor={id + '-alias'}>Project alias</label>
      <Input
        type="text"
        id={id + '-alias'}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={invalidAlias}
        aria-describedby={id + '-rules'}
        placeholder="garden-lab"
        value={alias}
        disabled={disabled}
        onChange={(event) => editAlias(event.currentTarget.value)}
      />
      <p id={id + '-rules'} role={invalidAlias ? 'alert' : undefined}>
        Use 1–24 lowercase letters, digits or hyphens. Start with a letter. The
        alias demo is reserved.
      </p>
      {'source' in state && <Preview source={state.source} alias={alias} />}
      {state.stage === 'reading' && <p role="status">Reading locally…</p>}
      {state.stage === 'checking' && <p role="status">Checking with Flexo…</p>}
      {state.stage === 'checked' && (
        <p role="status">
          Flexo verified {state.review.count} elements. Confirm to create{' '}
          {alias}.
        </p>
      )}
      {creating && (
        <p role="status">Creating {alias}. Keep this window open…</p>
      )}
      {'error' in state && state.error && <p role="alert">{state.error}</p>}
      <div className="dialog-actions">
        <Button
          variant="outline"
          disabled={creating}
          onClick={() => toggle(false)}
        >
          Cancel
        </Button>
        {'review' in state ? (
          <Button
            key="confirm"
            disabled={disabled}
            onClick={() => void confirm()}
          >
            Confirm import
          </Button>
        ) : (
          <Button key="check" disabled={!canCheck} onClick={() => void check()}>
            Check with Flexo
          </Button>
        )}
      </div>
    </>
  );
}

export function FlexoImport({
  busy,
  onBrowse,
}: {
  busy: boolean;
  onBrowse: () => void;
}) {
  const session = useImport(busy);
  const { state, alias, toggle } = session;
  const browseAfterClose = useRef(false);
  const creating = state.stage === 'creating';
  const finished = state.stage === 'created' || state.stage === 'uncertain';
  return (
    <Dialog open={state.stage !== 'closed'} onOpenChange={toggle}>
      <DialogTrigger asChild>
        <Button
          className="flexo-import-button"
          variant="outline"
          disabled={busy}
        >
          Import to Flexo
        </Button>
      </DialogTrigger>
      <DialogContent
        className="app-dialog"
        showCloseButton={!creating}
        onCloseAutoFocus={(event) => {
          if (!browseAfterClose.current) return;
          event.preventDefault();
          browseAfterClose.current = false;
          onBrowse();
        }}
      >
        <DialogTitle>Import to Flexo</DialogTitle>
        <div className="flexo-import">
          {finished ? (
            <>
              {state.stage === 'created' ? (
                <DialogDescription role="status">
                  Created {alias} in Flexo.
                </DialogDescription>
              ) : (
                <DialogDescription role="alert">
                  The import outcome is unknown. Check for {alias} in Open from
                  Flexo. If missing, restart the launcher to verify the saved
                  state. Do not send the import again.
                </DialogDescription>
              )}
              <p>
                Choose Open from Flexo to find <strong>{alias}</strong>. Your
                current work stays open until you choose another project.
              </p>
              <div className="dialog-actions">
                <Button variant="outline" onClick={() => toggle(false)}>
                  Done
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => {
                    browseAfterClose.current = true;
                    toggle(false);
                  }}
                >
                  Open from Flexo
                </Button>
              </div>
            </>
          ) : (
            state.stage !== 'closed' && (
              <ImportFields session={session} busy={busy} />
            )
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

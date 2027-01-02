import { useState } from 'react';
import { Button } from '$lib/ui/primitives/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '$lib/ui/primitives/native-select';
import {
  connectionForEdit,
  type ConnectionEdit,
} from '$lib/workspace/editing/connection-edit';
import {
  compatiblePorts,
  structuralPorts,
  type PortEndpoint,
} from '$lib/workspace/editing/structure';
import type { ModelElement, ModelSnapshot } from '$lib/workspace/project';
import type { EvaluatedView } from '$lib/workspace/views';

const address = (port: PortEndpoint) => port.usage + '.' + port.port;
const endpoint = ({ usage, port }: PortEndpoint) => ({ usage, port });

export function ConnectionEditForm({
  model,
  view,
  selected,
  busy,
  onClose,
  onReview,
}: {
  model: ModelSnapshot | null;
  view: EvaluatedView | null;
  selected?: ModelElement;
  busy: boolean;
  onClose: () => void;
  onReview: (command: ConnectionEdit) => void;
}) {
  const [action, chooseAction] = useState('to');
  const [replacement, chooseReplacement] = useState('');
  if (!model || !view || !selected)
    return (
      <p role="alert">
        This selection is no longer available. Reopen the diagram.
      </p>
    );
  const id = selected.id;
  const current = connectionForEdit(model, view, id);
  if (!current)
    return (
      <p role="alert">
        Select a named connection between two distinct, typed ports in this
        view.
      </p>
    );
  const { owner, name, from, to } = current;
  const candidates = structuralPorts(model, view).filter(
    (port) =>
      port.usage.startsWith(owner + '::') &&
      (action === 'to'
        ? port.symbol !== to.symbol && compatiblePorts(from, port)
        : port.symbol !== from.symbol && compatiblePorts(port, to)),
  );
  const chosen = candidates.find((port) => address(port) === replacement);
  const remove = action === 'remove';
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const change = remove
          ? 'remove'
          : chosen && {
              end: action === 'from' ? ('from' as const) : ('to' as const),
              ...endpoint(chosen),
            };
        if (change)
          onReview({
            kind: 'editConnection',
            view: view.view,
            owner,
            name,
            from: endpoint(from),
            to: endpoint(to),
            change,
          });
      }}
    >
      <p className="endpoint-summary">
        <strong>{id}</strong>
      </p>
      <p className="endpoint-summary">
        {address(from)} → {address(to)}
      </p>
      <label htmlFor="connection-action">Connection action</label>
      <NativeSelect
        id="connection-action"
        value={action}
        disabled={busy}
        onChange={(event) => {
          chooseAction(event.target.value);
          chooseReplacement('');
        }}
      >
        <NativeSelectOption value="to">Change target port</NativeSelectOption>
        <NativeSelectOption value="from">Change source port</NativeSelectOption>
        <NativeSelectOption value="remove">
          Remove connection
        </NativeSelectOption>
      </NativeSelect>
      {remove ? (
        <p>
          This removes the connection declaration from the model in every view.
          Both ports and their parts remain.
        </p>
      ) : (
        <>
          <label htmlFor="replacement-port">Replacement port</label>
          <NativeSelect
            id="replacement-port"
            disabled={busy || !candidates.length}
            value={replacement}
            onChange={(event) => chooseReplacement(event.target.value)}
          >
            <NativeSelectOption value="">
              Choose a compatible port
            </NativeSelectOption>
            {candidates.map((port) => (
              <NativeSelectOption key={port.symbol} value={address(port)}>
                {address(port)} ({port.direction}, {port.type})
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {chosen && (
            <p className="endpoint-summary">
              {address(action === 'from' ? chosen : from)} →{' '}
              {address(action === 'to' ? chosen : to)}
            </p>
          )}
          {!candidates.length && (
            <p>No other compatible port is available in this owner.</p>
          )}
        </>
      )}
      <div className="dialog-actions">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={busy || (!remove && !chosen)}>
          {remove ? 'Review removal' : 'Review source'}
        </Button>
      </div>
    </form>
  );
}

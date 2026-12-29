import { useId, useState, type ReactNode } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '$lib/ui/primitives/button';
import { Input } from '$lib/ui/primitives/input';
import {
  NativeSelect,
  NativeSelectOption,
} from '$lib/ui/primitives/native-select';
import type { SemanticCommand } from '$lib/workspace/editing';
import {
  drawingEditProblem,
  type DrawingControls,
  type DrawingDraft,
} from './flexo-save-client';
import {
  maxAttributes,
  maxDefinitions,
  maxParts,
  type StructureEdit,
} from './drawing-source';

export function DrawingButton({
  drawing,
  busy,
  onEdit,
}: {
  drawing: DrawingControls;
  busy: boolean;
  onEdit: () => void;
}) {
  const reason = busy
    ? 'Wait for the current editor operation to finish.'
    : drawing.unavailable;
  const description = reason ?? 'Edit drawing locally';
  return (
    <Button
      type="button"
      className="flexo-edit-button"
      variant="ghost"
      aria-label="Edit drawing"
      aria-description={description}
      title={description}
      aria-haspopup="dialog"
      aria-disabled={!!reason}
      onClick={reason ? undefined : onEdit}
    >
      <Pencil aria-hidden="true" />
      <span className="button-label">Edit drawing</span>
    </Button>
  );
}

type Props = {
  drawing: DrawingControls;
  busy: boolean;
  onClose: () => void;
  onReview: (command: SemanticCommand) => void;
  onDraft: (draft: DrawingDraft) => void;
};
type Context = Props & {
  owner: string;
  details: string;
  conflict?: string;
};
type Action = 'parts' | 'definition' | 'attribute' | 'value';

function Choice({
  label,
  value,
  options,
  onChange,
  disabled,
  details,
}: {
  label: string;
  value: string;
  options: readonly (
    string | { value: string; label: string; disabled?: boolean }
  )[];
  onChange: (value: string) => void;
  disabled?: boolean;
  details?: string;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <NativeSelect
        id={id}
        disabled={disabled}
        value={value}
        aria-describedby={details}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {options.map((option) => {
          const item =
            typeof option === 'string'
              ? { value: option, label: option }
              : option;
          return (
            <NativeSelectOption
              key={item.value}
              value={item.value}
              disabled={item.disabled}
            >
              {item.label}
            </NativeSelectOption>
          );
        })}
      </NativeSelect>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  disabled,
  details,
  numeric,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  details: string;
  numeric?: boolean;
}) {
  const id = useId();
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        type="text"
        inputMode={numeric ? 'numeric' : 'text'}
        autoComplete="off"
        spellCheck={false}
        required={!disabled}
        value={value}
        disabled={disabled}
        aria-describedby={details}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </>
  );
}

const draftLabel = {
  addition: 'Prepare part',
  rename: 'Prepare rename',
  retype: 'Prepare type change',
  definition: 'Prepare definition',
  attribute: 'Prepare attribute',
  value: 'Prepare value change',
};

function canvasCommand(
  packageName: string,
  edit: StructureEdit,
): SemanticCommand | undefined {
  if (packageName !== 'Drawing' || edit.owner !== 'Canvas') return;
  const owner = 'Drawing::Canvas';
  if (edit.kind === 'addition')
    return {
      kind: 'createPart',
      owner,
      type: `Drawing::${edit.newType}`,
      name: edit.newName,
    };
  if (edit.kind === 'rename')
    return {
      kind: 'rename',
      target: `${owner}::${edit.oldName}`,
      name: edit.newName,
    };
}

function ChangeForm({
  context,
  edit,
  hint,
  children,
}: {
  context: Context;
  edit: StructureEdit;
  hint: string;
  children: ReactNode;
}) {
  const { drawing, busy, details, conflict, onDraft, onReview, onClose } =
    context;
  const command = canvasCommand(drawing.packageName, edit);
  const problem = conflict ?? drawingEditProblem(drawing, edit);
  const ready =
    !busy &&
    !problem &&
    !!edit.newName &&
    !!edit.newType &&
    (edit.kind !== 'value' || edit.oldType !== edit.newType);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        if (command) onReview(command);
        else onDraft({ snapshot: drawing.snapshot, edit });
      }}
    >
      <p>
        {command
          ? 'Review and apply the source change locally. To publish it to the demo branch, choose Save to Flexo afterwards.'
          : 'Prepare a local draft in generated.sysml. Check the change and choose Apply source, then Save to Flexo to publish it.'}
      </p>
      {children}
      <div id={details}>
        {problem ? (
          <div className="dialog-error" role="alert">
            {problem}
          </div>
        ) : (
          <p>{hint}</p>
        )}
      </div>
      <div className="dialog-actions">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ready}>
          {command ? 'Review source' : draftLabel[edit.kind]}
        </Button>
      </div>
    </form>
  );
}

function partHint(edit: StructureEdit, canRetype: boolean) {
  const { owner, kind, newType, oldType, oldName, newName } = edit;
  if (kind === 'addition') return `Add a new ${newType} part to ${owner}.`;
  if (kind === 'retype')
    return `Change ${owner}::${oldName} from ${oldType} to ${newType}. Select ${oldType} again to rename this part instead.`;
  const rename = `Rename ${owner}::${oldName} and keep its type (${newType}).`;
  if (!canRetype) return rename;
  return newName
    ? rename + ' Clear the name to change the type instead.'
    : rename +
        ' Or select another type to prepare a draft in generated.sysml and review it before choosing Apply source.';
}

function partEdit(
  owner: string,
  selected: DrawingControls['parts'][number] | undefined,
  type: string,
  name: string,
): StructureEdit {
  const retyping = !!selected && selected.type !== type;
  return {
    kind: !selected ? 'addition' : retyping ? 'retype' : 'rename',
    owner,
    oldName: selected?.name ?? null,
    newName: retyping ? selected.name : name,
    oldType: selected?.type ?? null,
    newType: type,
  };
}

function PartEditor({ context }: { context: Context }) {
  const { drawing, owner } = context;
  const parts = drawing.parts.filter((item) => item.owner === owner);
  const types = drawing.types.filter((type) => type !== owner);
  if (!types.length || (!parts.length && !drawing.canAdd))
    return (
      <>
        <p role="status">
          {!types.length
            ? `Add another part definition before adding a part to ${owner}. A definition cannot contain itself.`
            : `This drawing already has ${maxParts} parts. Choose another owner to edit an existing part.`}
        </p>
        <div className="dialog-actions">
          <Button type="button" variant="outline" onClick={context.onClose}>
            Cancel
          </Button>
        </div>
      </>
    );
  return <PartFields context={context} parts={parts} types={types} />;
}

function PartFields({
  context,
  parts,
  types,
}: {
  context: Context;
  parts: DrawingControls['parts'];
  types: string[];
}) {
  const { drawing, owner, busy, details } = context;
  const [part, setPart] = useState(parts[0]?.name ?? 'add-part');
  const [type, setType] = useState(parts[0]?.type ?? types[0]!);
  const [name, setName] = useState('');
  const selected = parts.find((item) => item.name === part);
  const edit = partEdit(owner, selected, type, name);
  const retyping = edit.kind === 'retype';
  const canRetype = drawing.canRetype && types.length > 1;
  const showType = selected
    ? canRetype
    : drawing.snapshot.canExtend || types.length > 1;
  return (
    <ChangeForm context={context} edit={edit} hint={partHint(edit, canRetype)}>
      <Choice
        label="Part"
        value={part}
        disabled={busy}
        options={[
          ...parts.map((item) => item.name),
          ...(drawing.canAdd ? [{ value: 'add-part', label: 'Add part' }] : []),
        ]}
        onChange={(next) => {
          setPart(next);
          setName('');
          setType(parts.find((item) => item.name === next)?.type ?? types[0]!);
        }}
      />
      {showType && (
        <Choice
          label="Part type"
          value={type}
          options={types}
          details={details}
          disabled={busy || (!!selected && !!name)}
          onChange={(next) => {
            if (types.includes(next)) setType(next);
          }}
        />
      )}
      <Field
        label="Part name"
        value={name}
        onChange={setName}
        disabled={busy || retyping}
        details={details}
      />
    </ChangeForm>
  );
}

function StructureEditor({
  action,
  context,
}: {
  action: Exclude<Action, 'parts'>;
  context: Context;
}) {
  const { drawing, owner, busy, details } = context;
  const attributes = drawing.attributes.filter((item) => item.owner === owner);
  const previous = action === 'value' ? attributes[0] : undefined;
  const [name, setName] = useState(previous?.name ?? '');
  const [value, setValue] = useState(previous?.value ?? '');
  const definition = action === 'definition';
  const selected =
    action === 'value'
      ? attributes.find((item) => item.name === name)
      : undefined;
  const edit: StructureEdit = {
    kind: action,
    owner,
    oldName: selected?.name ?? null,
    newName: name,
    oldType: selected?.value ?? null,
    newType: definition ? name : value,
  };
  const hint = definition
    ? `Create a part definition in ${owner}. Save it before adding parts or attributes to it.`
    : 'Use a whole number from 0 to 999999.';
  return (
    <ChangeForm context={context} edit={edit} hint={hint}>
      {action === 'value' ? (
        <Choice
          label="Attribute"
          value={name}
          disabled={busy}
          options={attributes.map((item) => item.name)}
          onChange={(next) => {
            setName(next);
            setValue(
              attributes.find((item) => item.name === next)?.value ?? '',
            );
          }}
        />
      ) : (
        <Field
          label={definition ? 'Definition name' : 'Attribute name'}
          value={name}
          onChange={setName}
          disabled={busy}
          details={details}
        />
      )}
      {!definition && (
        <Field
          label="Attribute value"
          value={value}
          onChange={setValue}
          numeric
          disabled={busy}
          details={details}
        />
      )}
    </ChangeForm>
  );
}

export function FlexoDrawingForm(props: Props) {
  const { drawing, busy } = props;
  const id = useId();
  const [snapshot] = useState(drawing.snapshot);
  const [action, setAction] = useState<Action>(
    drawing.types.length ? 'parts' : 'definition',
  );
  const [scope, setScope] = useState(drawing.owners[0]!);
  const owners =
    action === 'value'
      ? drawing.owners.filter((owner) =>
          drawing.attributes.some((item) => item.owner === owner),
        )
      : drawing.owners;
  const owner =
    action === 'definition'
      ? drawing.packageName
      : owners.includes(scope)
        ? scope
        : owners[0]!;
  const conflict =
    snapshot !== drawing.snapshot
      ? 'The drawing has changed. Close this dialog and reopen Edit drawing.'
      : drawing.unavailable;
  const context = { ...props, owner, details: id + '-details', conflict };
  const actions = [
    { value: 'parts', label: 'Edit parts', disabled: !drawing.types.length },
    {
      value: 'definition',
      label: 'Add part definition',
      disabled: drawing.owners.length - 1 >= maxDefinitions,
    },
    {
      value: 'attribute',
      label: 'Add attribute',
      disabled: drawing.attributes.length >= maxAttributes,
    },
    {
      value: 'value',
      label: 'Change attribute',
      disabled: !drawing.attributes.length,
    },
  ] as const;
  return (
    <div className="flexo-drawing">
      {snapshot.canExtend && (
        <div className="flexo-drawing-context">
          <Choice
            label="Action"
            value={action}
            disabled={busy}
            options={actions}
            onChange={(next) => {
              const item = actions.find(
                (candidate) => candidate.value === next,
              );
              if (item) setAction(item.value);
            }}
          />
          {action !== 'definition' && (
            <Choice
              label="Owner"
              value={owner}
              options={owners}
              disabled={busy || owners.length < 2}
              onChange={setScope}
            />
          )}
        </div>
      )}
      {action === 'parts' ? (
        <PartEditor key={owner} context={context} />
      ) : (
        <StructureEditor
          key={action + ':' + owner}
          action={action}
          context={context}
        />
      )}
    </div>
  );
}

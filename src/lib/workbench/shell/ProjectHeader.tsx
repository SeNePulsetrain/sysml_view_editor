import type { ReactNode, Ref } from 'react';
import { FilePlus2, FolderOpen, Download, Folders } from 'lucide-react';
import { Button } from '$lib/ui/primitives/button';
import { AppearanceSettings } from '$lib/ui/AppearanceSettings';
import type { WorkspaceState } from '$lib/workspace/createWorkspace';
import { Brand } from '../entry/Brand';
import { DrawingButton } from '../entry/FlexoDrawingForm';
import type { DrawingControls, DrawingDraft } from '../entry/flexo-save-client';
import { FlexoHistoryButton } from '../entry/FlexoHistory';
import type { StagedTransfer } from '../entry/flexo-transfer-client';
import { FlexoSave } from '../entry/FlexoSave';
import type { FlexoSnapshot } from '../entry/FlexoPicker';
import type { SharedView } from '../entry/flexo-layout-client';
import { EditorTour } from './EditorTour';

export type ProjectOrigin =
  | string
  | {
      label: string;
      details: string;
      snapshot?: FlexoSnapshot;
      shared?: SharedView;
      blocked?: boolean;
    };

function copyStatus(
  state: Pick<WorkspaceState, 'project' | 'dirty'>,
  origin: ProjectOrigin,
) {
  const { project, dirty } = state;
  if (!project || typeof origin === 'string' || !origin.snapshot?.canHistory)
    return dirty ? ' · modified' : '';
  const { documents, drafts } = project;
  if (
    drafts.length !== documents.length ||
    drafts.some(
      (draft, index) =>
        draft.name !== documents[index]?.name ||
        draft.text !== documents[index]?.text,
    )
  )
    return ' · local draft';
  if (
    documents.length !== 1 ||
    documents[0]?.name !== 'generated.sysml' ||
    documents[0]?.text !== origin.snapshot.text
  )
    return ' · source changed';
  return dirty ? ' · not downloaded' : '';
}

export function ProjectHeader({
  state,
  origin,
  active,
  projectsRef,
  recovery,
  onHome,
  onProjects,
  onNew,
  onOpen,
  onDownload,
  onSaved,
  onBlocked,
  onStage,
  onRevert,
  drawing,
  onEditDrawing,
  layout,
}: {
  state: Pick<WorkspaceState, 'project' | 'dirty' | 'busy'>;
  origin: ProjectOrigin;
  active: boolean;
  projectsRef: Ref<HTMLButtonElement>;
  recovery: ReactNode;
  layout?: ReactNode;
  onHome: () => void;
  onProjects: () => void;
  onNew: () => void;
  onOpen: () => void;
  onDownload: () => void;
  onSaved: (commit: string, text: string) => void;
  onBlocked: () => void;
  onStage: (change: StagedTransfer) => void;
  onRevert: (draft: DrawingDraft) => void;
  drawing?: DrawingControls;
  onEditDrawing: () => void;
}) {
  return (
    <header className="topbar">
      <Brand onHome={onHome} />
      <Button
        ref={projectsRef}
        variant="ghost"
        aria-label="Projects"
        onClick={onProjects}
      >
        <Folders aria-hidden="true" />
        <span className="button-label">Projects</span>
      </Button>
      <div className="project-identity">
        <span className="project-name">
          {state.project?.name ?? 'Workspace'}
          {copyStatus(state, origin)}
        </span>
        <small
          className="project-origin"
          title={typeof origin === 'string' ? undefined : origin.details}
        >
          {typeof origin === 'string' ? origin : origin.label}
        </small>
      </div>
      <nav aria-label="Project actions">
        <EditorTour />
        <AppearanceSettings active={active} />
        {recovery}
        <Button
          variant="ghost"
          disabled={state.busy}
          aria-label="New project"
          onClick={onNew}
        >
          <FilePlus2 aria-hidden="true" />
          <span className="button-label">New project</span>
        </Button>
        <Button
          variant="ghost"
          disabled={state.busy}
          aria-label="Open"
          onClick={onOpen}
        >
          <FolderOpen aria-hidden="true" />
          <span className="button-label">Open</span>
        </Button>
        {active && layout}
        {active && drawing && (
          <DrawingButton
            drawing={drawing}
            busy={state.busy}
            onEdit={onEditDrawing}
          />
        )}
        {active &&
          drawing?.snapshot.canHistory &&
          typeof origin !== 'string' &&
          !origin.blocked && (
            <FlexoHistoryButton
              key={'history:' + drawing.snapshot.commit}
              drawing={drawing}
              busy={state.busy}
              onRevert={onRevert}
            />
          )}
        {active &&
          typeof origin !== 'string' &&
          origin.snapshot &&
          state.project && (
            <FlexoSave
              key={origin.snapshot.commit}
              snapshot={origin.snapshot}
              project={state.project}
              busy={state.busy}
              onSaved={onSaved}
              blocked={!!origin.blocked}
              onBlocked={onBlocked}
              onStage={onStage}
            />
          )}
        <Button
          variant="default"
          data-tour-download
          disabled={!state.project || state.busy}
          onClick={onDownload}
        >
          <Download aria-hidden="true" />
          Download project
        </Button>
      </nav>
    </header>
  );
}

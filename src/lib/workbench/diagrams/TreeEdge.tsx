import { BaseEdge, getSmoothStepPath, type EdgeProps } from '@xyflow/react';

export function TreeEdge(props: EdgeProps) {
  const [path, x, y] = getSmoothStepPath(props);
  // Sibling routes share the middle segment. Put each label on the
  // separate last leg when a full inter-layer gap is available.
  const atTarget = props.targetY - props.sourceY >= 56;
  return (
    <BaseEdge
      id={props.id}
      path={path}
      label={props.label}
      labelX={atTarget ? props.targetX : x}
      labelY={atTarget ? props.targetY - 15 : y}
      style={props.style}
      interactionWidth={props.interactionWidth}
    />
  );
}

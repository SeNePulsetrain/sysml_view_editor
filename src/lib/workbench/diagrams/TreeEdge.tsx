import {
  BaseEdge,
  getSmoothStepPath,
  useStore,
  type EdgeProps,
} from '@xyflow/react';

export function TreeEdge(props: EdgeProps) {
  const [path, x, y] = getSmoothStepPath(props);
  // Only siblings turning the same way share the middle segment. Leave
  // labels between nodes when the branches diverge or the gap is too small.
  const branches = props.data?.branches as readonly string[];
  const atTarget = useStore((state) => {
    if (props.targetY - props.sourceY < 56) return false;
    const dx = props.targetX - props.sourceX;
    return branches.some((to) => {
      if (to === props.target) return false;
      const sibling = state.nodeLookup.get(to);
      if (!sibling?.measured.width) return false;
      const other =
        sibling.internals.positionAbsolute.x +
        sibling.measured.width / 2 -
        props.sourceX;
      return Math.abs(dx) < 1 || dx * other > 0;
    });
  });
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

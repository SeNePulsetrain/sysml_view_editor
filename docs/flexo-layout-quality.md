# Reviewing overview layout quality

Use `render_view` to identify a package or definition overview and its current
symbol IDs. Request `review_layout` at that exact base and layout version with
`moves: []` and `arrange: "improve"`. On a saved layout, list only the symbols
you intend to free in `movable`, for example `["n0"]`. All remaining positions
stay fixed. On version zero, omitting the list allows all symbols to move.
The layout format stores positions and has no manual-edit marker.

The reviewer tries to shift overlapping or obstructing symbols outside measured
branch and label bounds. If needed, it tries the existing balanced tree or
layered package template on the allowed symbols. The editor recomputes routes
from positions. Each candidate is rendered again. Compare `previousQuality`,
`quality`, `moves` and the PNG. The tool issues a review only when an initial
problem was measured and all measured warnings disappear. No view or model is
saved by review. Use the existing separate approval and `save_layout` flow.
A returned `layoutProposal` carries coordinates for independent review.

## Measurement limits

The check covers up to 64 symbols and 48 fully measured SVG paths. It counts
overlapping symbol boxes, labels on symbols or labels, paths through symbols,
later paths over earlier labels and crossing pairs of independent paths.
Path checks use samples up to eight diagram units apart, with at most 512
intervals and 96 segments after merging straight runs. Shared endpoints,
coincident paths, exact touches and individual glyphs are outside the crossing
check. The issue list shows at most 32 examples. Inspect the preview for
visual clarity, especially near bends. Nested structure views are unsupported.

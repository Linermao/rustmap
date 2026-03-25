import type {
  ArtifactContract,
  GraphEdge,
  GraphNode,
  RustItem,
  WarningItem,
} from './artifact-contract'
import type {
  CrateFilterState,
  HighlightSet,
  InspectorViewModel,
  KindFilterState,
  RelationSummaryItem,
} from '../app/types'

export interface GraphEdgeWithId extends GraphEdge {
  id: string
}

export function createGraphEdgeId(edge: GraphEdge, index: number): string {
  return `${edge.kind}:${edge.from}->${edge.to}:${index}`
}

export function withEdgeIds(edges: GraphEdge[]): GraphEdgeWithId[] {
  return edges.map((edge, index) => ({
    ...edge,
    id: createGraphEdgeId(edge, index),
  }))
}

export function buildItemIndex(artifact: ArtifactContract): Map<string, RustItem> {
  const index = new Map<string, RustItem>()

  for (const crateItem of artifact.crates) {
    for (const moduleItem of crateItem.modules) {
      for (const item of moduleItem.items) {
        index.set(item.id, item)
      }
    }
  }

  return index
}

export function buildWarningIndex(
  warnings: WarningItem[],
): Map<string, WarningItem[]> {
  const index = new Map<string, WarningItem[]>()

  for (const warning of warnings) {
    if (!warning.item_id) {
      continue
    }

    const current = index.get(warning.item_id) ?? []
    current.push(warning)
    index.set(warning.item_id, current)
  }

  return index
}

function crateFromPath(path: string): string | null {
  const [crateName] = path.split('::')
  if (!crateName) {
    return null
  }
  return crateName.length > 0 ? crateName : null
}

function crateFromNodeId(nodeId: string): string | null {
  return crateFromPath(nodeId)
}

export function buildNodeCrateIndex(
  graphNodes: GraphNode[],
  byContainer: Record<string, string[]>,
): Map<string, string> {
  const nodeCrateIndex = new Map<string, string>()

  for (const [containerPath, nodeIds] of Object.entries(byContainer)) {
    const crateName = crateFromPath(containerPath)
    if (!crateName) {
      continue
    }

    for (const nodeId of nodeIds) {
      nodeCrateIndex.set(nodeId, crateName)
    }
  }

  for (const node of graphNodes) {
    if (nodeCrateIndex.has(node.id)) {
      continue
    }
    nodeCrateIndex.set(node.id, crateFromNodeId(node.id) ?? 'unknown')
  }

  return nodeCrateIndex
}

export function filterGraphByCrateThenKind(
  graphNodes: GraphNode[],
  graphEdges: GraphEdgeWithId[],
  nodeCrateIndex: Map<string, string>,
  crateFilter: CrateFilterState,
  kindFilter: KindFilterState,
): {
  crateFilteredNodes: GraphNode[]
  crateFilteredNodeIds: Set<string>
  visibleNodes: GraphNode[]
  visibleEdges: GraphEdgeWithId[]
  visibleNodeIds: Set<string>
} {
  const crateFilteredNodes = graphNodes.filter((node) => {
    const crateName = nodeCrateIndex.get(node.id)
    if (!crateName) {
      return true
    }
    return crateFilter[crateName] !== false
  })
  const crateFilteredNodeIds = new Set(crateFilteredNodes.map((node) => node.id))
  const visibleNodes = crateFilteredNodes.filter(
    (node) => kindFilter[node.kind] !== false,
  )
  const visibleNodeIds = new Set(visibleNodes.map((node) => node.id))
  const visibleEdges = graphEdges.filter(
    (edge) => visibleNodeIds.has(edge.from) && visibleNodeIds.has(edge.to),
  )

  return {
    crateFilteredNodes,
    crateFilteredNodeIds,
    visibleNodes,
    visibleEdges,
    visibleNodeIds,
  }
}

export function computeHighlightSet(
  selectedNodeId: string | null,
  visibleEdges: GraphEdgeWithId[],
  visibleNodeIds: Set<string>,
): HighlightSet {
  if (!selectedNodeId || !visibleNodeIds.has(selectedNodeId)) {
    return {
      nodeIds: new Set(visibleNodeIds),
      edgeIds: new Set(visibleEdges.map((edge) => edge.id)),
    }
  }

  const nodeIds = new Set<string>([selectedNodeId])
  const edgeIds = new Set<string>()

  for (const edge of visibleEdges) {
    // Downstream-only highlighting: only keep edges that originate from selection.
    if (edge.from !== selectedNodeId) {
      continue
    }

    edgeIds.add(edge.id)
    nodeIds.add(edge.to)
  }

  return {
    nodeIds,
    edgeIds,
  }
}

function buildRelationSummary(
  selectedNodeId: string,
  selectedNodeKind: string,
  nodeKindIndex: Map<string, string>,
  edges: GraphEdgeWithId[],
): RelationSummaryItem[] {
  const relations: RelationSummaryItem[] = []

  for (const edge of edges) {
    if (edge.from !== selectedNodeId) {
      continue
    }

    const peerKind = nodeKindIndex.get(edge.to) ?? 'unknown'

    let relationLabel: string = edge.kind
    if (edge.kind === 'impl') {
      relationLabel = 'impl trait'
    } else if (edge.kind === 'inherit') {
      relationLabel = 'inherit trait'
    } else if (edge.kind === 'use' && selectedNodeKind === 'struct' && peerKind === 'struct') {
      relationLabel = 'contain'
    } else if (edge.kind === 'use') {
      relationLabel = 'use'
    }

    relations.push({
      edgeKind: edge.kind,
      relationLabel,
      sourceContext: edge.source_context,
      peerId: edge.to,
      peerKind,
    })
  }

  return relations
}

export function buildInspectorViewModel(
  artifact: ArtifactContract,
  itemIndex: Map<string, RustItem>,
  warningIndex: Map<string, WarningItem[]>,
  selectedNodeId: string | null,
): InspectorViewModel | null {
  if (!selectedNodeId) {
    return null
  }

  const node = artifact.graph_index.nodes.find((candidate) => candidate.id === selectedNodeId)
  if (!node) {
    return null
  }

  const item = itemIndex.get(selectedNodeId) ?? null
  const location =
    item?.file && item.span
      ? {
          file: item.file,
          line: item.span.start_line + 1,
          col: item.span.start_col + 1,
        }
      : null

  const edgeList = withEdgeIds(artifact.graph_index.edges)
  const nodeKindIndex = new Map(
    artifact.graph_index.nodes.map((graphNode) => [graphNode.id, graphNode.kind]),
  )
  const relations = buildRelationSummary(selectedNodeId, node.kind, nodeKindIndex, edgeList)
  const relationCountByLabel = relations.reduce<Record<string, number>>((acc, relation) => {
    acc[relation.relationLabel] = (acc[relation.relationLabel] ?? 0) + 1
    return acc
  }, {})

  return {
    node,
    item,
    location,
    relations,
    relationCountByLabel,
    warnings: warningIndex.get(selectedNodeId) ?? [],
  }
}

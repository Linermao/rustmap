import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { TopBar } from '../components/TopBar'
import { LeftRail } from '../components/LeftRail'
import { GraphCanvas, type GraphCanvasHandle } from '../components/GraphCanvas'
import { InspectorDrawer } from '../components/InspectorDrawer'
import { useAppState } from './app-state-context'
import { appShellTw, inspectorWidthVariants } from '../styles/app-shell.styles'
import {
  artifactContractSchema,
  formatArtifactContractError,
} from '../lib/artifact-contract'
import {
  buildNodeCrateIndex,
  buildInspectorViewModel,
  buildItemIndex,
  buildWarningIndex,
  computeHighlightSet,
  filterGraphByCrateThenKind,
  withEdgeIds,
} from '../lib/graph'

const EMPTY_VISIBLE_GRAPH = {
  crateFilteredNodes: [],
  crateFilteredNodeIds: new Set<string>(),
  visibleNodes: [],
  visibleEdges: [],
  visibleNodeIds: new Set<string>(),
}

export function AppShell() {
  const { state, dispatch } = useAppState()
  const graphCanvasRef = useRef<GraphCanvasHandle | null>(null)
  const [relationNavHistory, setRelationNavHistory] = useState<string[]>([])
  const pendingFocusNodeIdRef = useRef<string | null>(null)

  const artifact = state.artifact.artifact
  const graphEdges = useMemo(() => (artifact ? withEdgeIds(artifact.graph_index.edges) : []), [artifact])
  const allNodeIds = useMemo(
    () => new Set((artifact?.graph_index.nodes ?? []).map((node) => node.id)),
    [artifact],
  )
  const nodeKindById = useMemo(
    () =>
      new Map(
        (artifact?.graph_index.nodes ?? []).map((node) => [node.id, node.kind]),
      ),
    [artifact],
  )
  const nodeCrateById = useMemo(
    () =>
      artifact
        ? buildNodeCrateIndex(
            artifact.graph_index.nodes,
            artifact.graph_index.by_container,
          )
        : new Map<string, string>(),
    [artifact],
  )

  const visibleGraph = useMemo(() => {
    if (!artifact) {
      return EMPTY_VISIBLE_GRAPH
    }

    return filterGraphByCrateThenKind(
      artifact.graph_index.nodes,
      graphEdges,
      nodeCrateById,
      state.graphView.crateFilter,
      state.graphView.kindFilter,
    )
  }, [
    artifact,
    graphEdges,
    nodeCrateById,
    state.graphView.crateFilter,
    state.graphView.kindFilter,
  ])

  const crateItems = useMemo(() => {
    if (!artifact) {
      return []
    }

    const countByCrate = artifact.graph_index.nodes.reduce<Map<string, number>>(
      (acc, node) => {
        const crateName = nodeCrateById.get(node.id) ?? 'unknown'
        acc.set(crateName, (acc.get(crateName) ?? 0) + 1)
        return acc
      },
      new Map(),
    )

    return Object.keys(state.graphView.crateFilter)
      .map((crateName) => ({
        crateName,
        total: countByCrate.get(crateName) ?? 0,
        active: state.graphView.crateFilter[crateName] !== false,
      }))
      .sort((a, b) => {
        if (a.active !== b.active) {
          return a.active ? -1 : 1
        }

        if (a.total !== b.total) {
          return b.total - a.total
        }

        return a.crateName.localeCompare(b.crateName)
      })
  }, [artifact, nodeCrateById, state.graphView.crateFilter])

  const kindItems = useMemo(() => {
    if (!artifact) {
      return []
    }

    const crateScopedKindCount = visibleGraph.crateFilteredNodes.reduce<Map<string, number>>(
      (acc, node) => {
        acc.set(node.kind, (acc.get(node.kind) ?? 0) + 1)
        return acc
      },
      new Map(),
    )

    return Object.keys(state.graphView.kindFilter)
      .map((kind) => ({
        kind,
        total: crateScopedKindCount.get(kind) ?? 0,
        active: state.graphView.kindFilter[kind] !== false,
      }))
      .sort((a, b) => {
        if (a.active !== b.active) {
          return a.active ? -1 : 1
        }

        if (a.total !== b.total) {
          return b.total - a.total
        }

        return a.kind.localeCompare(b.kind)
      })
  }, [artifact, state.graphView.kindFilter, visibleGraph.crateFilteredNodes])

  useEffect(() => {
    const selectedNodeId = state.graphView.selection.nodeId
    if (!selectedNodeId) {
      return
    }

    if (!visibleGraph.visibleNodeIds.has(selectedNodeId)) {
      dispatch({ type: 'selection/clear' })
    }
  }, [dispatch, state.graphView.selection.nodeId, visibleGraph.visibleNodeIds])

  useEffect(() => {
    const pendingFocusNodeId = pendingFocusNodeIdRef.current
    if (!pendingFocusNodeId) {
      return
    }

    if (!visibleGraph.visibleNodeIds.has(pendingFocusNodeId)) {
      return
    }

    graphCanvasRef.current?.focusNode(pendingFocusNodeId)
    pendingFocusNodeIdRef.current = null
  }, [state.graphView.selection.nodeId, visibleGraph.visibleNodeIds])

  const highlightSet = useMemo(
    () =>
      computeHighlightSet(
        state.graphView.selection.nodeId,
        visibleGraph.visibleEdges,
        visibleGraph.visibleNodeIds,
      ),
    [state.graphView.selection.nodeId, visibleGraph.visibleEdges, visibleGraph.visibleNodeIds],
  )

  const itemIndex = useMemo(() => (artifact ? buildItemIndex(artifact) : new Map()), [artifact])
  const warningIndex = useMemo(
    () => (artifact ? buildWarningIndex(artifact.warnings) : new Map()),
    [artifact],
  )

  const inspectorViewModel = useMemo(() => {
    if (!artifact) {
      return null
    }

    return buildInspectorViewModel(
      artifact,
      itemIndex,
      warningIndex,
      state.graphView.selection.nodeId,
    )
  }, [artifact, itemIndex, state.graphView.selection.nodeId, warningIndex])

  const inspectorOpen = inspectorViewModel !== null

  const navigateToNode = useCallback(
    (targetNodeId: string, pushCurrentToHistory: boolean) => {
      if (!artifact || !allNodeIds.has(targetNodeId)) {
        return
      }

      const targetKind = nodeKindById.get(targetNodeId)
      const targetCrate = nodeCrateById.get(targetNodeId)
      if (!targetKind || !targetCrate) {
        return
      }

      if (pushCurrentToHistory) {
        const currentNodeId = state.graphView.selection.nodeId
        if (currentNodeId && currentNodeId !== targetNodeId) {
          setRelationNavHistory((prev) => [...prev, currentNodeId])
        }
      }

      if (state.graphView.crateFilter[targetCrate] === false) {
        dispatch({
          type: 'filter/set-crate',
          payload: {
            crate: targetCrate,
            enabled: true,
          },
        })
      }

      if (state.graphView.kindFilter[targetKind] === false) {
        dispatch({
          type: 'filter/set-kind',
          payload: {
            kind: targetKind,
            enabled: true,
          },
        })
      }

      dispatch({
        type: 'selection/set',
        payload: {
          nodeId: targetNodeId,
        },
      })
      pendingFocusNodeIdRef.current = targetNodeId
    },
    [
      allNodeIds,
      artifact,
      dispatch,
      nodeCrateById,
      nodeKindById,
      state.graphView.crateFilter,
      state.graphView.kindFilter,
      state.graphView.selection.nodeId,
    ],
  )

  const handleNavigateRelation = useCallback(
    (targetNodeId: string) => {
      navigateToNode(targetNodeId, true)
    },
    [navigateToNode],
  )

  const handleNavigateBack = useCallback(() => {
    if (relationNavHistory.length === 0) {
      return
    }

    const previousNodeId = relationNavHistory[relationNavHistory.length - 1]
    setRelationNavHistory((prev) => prev.slice(0, -1))
    navigateToNode(previousNodeId, false)
  }, [navigateToNode, relationNavHistory])

  const handleCloseInspector = useCallback(() => {
    setRelationNavHistory([])
    pendingFocusNodeIdRef.current = null
    dispatch({ type: 'selection/clear' })
  }, [dispatch])

  const handleGraphSelection = useCallback(
    (nodeId: string | null) => {
      setRelationNavHistory([])
      pendingFocusNodeIdRef.current = null
      dispatch({
        type: 'selection/set',
        payload: {
          nodeId,
        },
      })
    },
    [dispatch],
  )

  const handleUploadFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text()
        const unknownJson = JSON.parse(text) as unknown
        const parsed = artifactContractSchema.safeParse(unknownJson)

        if (!parsed.success) {
          setRelationNavHistory([])
          pendingFocusNodeIdRef.current = null
          dispatch({
            type: 'artifact/failed',
            payload: {
              message: formatArtifactContractError(parsed.error),
            },
          })
          return
        }

        dispatch({
          type: 'artifact/loaded',
          payload: {
            artifact: parsed.data,
            fileName: file.name,
          },
        })
        setRelationNavHistory([])
        pendingFocusNodeIdRef.current = null
      } catch (error) {
        const message =
          error instanceof Error
            ? `Invalid JSON: ${error.message}`
            : 'Invalid JSON: unable to parse file content.'

        setRelationNavHistory([])
        pendingFocusNodeIdRef.current = null
        dispatch({
          type: 'artifact/failed',
          payload: {
            message,
          },
        })
      }
    },
    [dispatch],
  )

  return (
    <div className={appShellTw.root}>
      <TopBar
        theme={state.ui.theme}
        hasArtifact={artifact !== null}
        hasSelection={state.graphView.selection.nodeId !== null}
        onToggleTheme={() => {
          dispatch({ type: 'ui/theme-toggle' })
        }}
        onUploadFile={handleUploadFile}
        onFitView={() => {
          graphCanvasRef.current?.fitView()
        }}
        onResetLayout={() => {
          graphCanvasRef.current?.resetLayout()
        }}
        onClearSelection={handleCloseInspector}
      />

      <main className={appShellTw.main}>
        <div className={appShellTw.layoutBase}>
          <LeftRail
            fileName={state.artifact.fileName}
            nodeCount={visibleGraph.visibleNodes.length}
            crateVisibleNodeCount={visibleGraph.crateFilteredNodes.length}
            edgeCount={visibleGraph.visibleEdges.length}
            warningCount={artifact?.warnings.length ?? 0}
            crateItems={crateItems}
            onToggleCrate={(crateName) => {
              dispatch({
                type: 'filter/toggle-crate',
                payload: {
                  crate: crateName,
                },
              })
            }}
            onSetAllCrates={(enabled) => {
              dispatch({
                type: 'filter/set-all-crates',
                payload: {
                  enabled,
                },
              })
            }}
            onInvertCrates={() => {
              dispatch({
                type: 'filter/invert-crates',
              })
            }}
            onIsolateCrate={(crateName) => {
              dispatch({
                type: 'filter/isolate-crate',
                payload: {
                  crate: crateName,
                },
              })
            }}
            kindItems={kindItems}
            onToggleKind={(kind) => {
              dispatch({
                type: 'filter/toggle-kind',
                payload: {
                  kind,
                },
              })
            }}
            onSetAllKinds={(enabled) => {
              dispatch({
                type: 'filter/set-all',
                payload: {
                  enabled,
                },
              })
            }}
            onInvertKinds={() => {
              dispatch({
                type: 'filter/invert',
              })
            }}
            onIsolateKind={(kind) => {
              dispatch({
                type: 'filter/isolate-kind',
                payload: {
                  kind,
                },
              })
            }}
            contractError={state.artifact.errorMessage}
            warnings={(artifact?.warnings ?? []).map(
              (warning) => `[${warning.severity}] ${warning.message}`,
            )}
          />

          <GraphCanvas
            ref={graphCanvasRef}
            hasArtifact={artifact !== null}
            nodes={visibleGraph.visibleNodes}
            edges={visibleGraph.visibleEdges}
            selection={state.graphView.selection}
            highlightSet={highlightSet}
            onSelectNode={handleGraphSelection}
          />

          <div className={inspectorWidthVariants({ open: inspectorOpen })}>
            <InspectorDrawer
              open={inspectorOpen}
              viewModel={inspectorViewModel}
              canGoBack={relationNavHistory.length > 0}
              onGoBack={handleNavigateBack}
              onNavigateRelation={handleNavigateRelation}
              onClose={handleCloseInspector}
            />
          </div>
        </div>
      </main>
    </div>
  )
}

import type {
  ArtifactContract,
  GraphEdge,
  GraphNode,
  RustItem,
  WarningItem,
} from '../lib/artifact-contract'

export type ThemeMode = 'light' | 'dark'

export interface NodeSelection {
  nodeId: string | null
}

export type KindFilterState = Record<string, boolean>
export type CrateFilterState = Record<string, boolean>

export interface HighlightSet {
  nodeIds: Set<string>
  edgeIds: Set<string>
}

export interface ArtifactState {
  status: 'idle' | 'ready' | 'error'
  artifact: ArtifactContract | null
  fileName: string | null
  errorMessage: string | null
}

export interface GraphViewState {
  selection: NodeSelection
  crateFilter: CrateFilterState
  kindFilter: KindFilterState
}

export interface UiState {
  theme: ThemeMode
}

export interface AppState {
  artifact: ArtifactState
  graphView: GraphViewState
  ui: UiState
}

export type AppAction =
  | {
      type: 'artifact/loaded'
      payload: {
        artifact: ArtifactContract
        fileName: string
      }
    }
  | {
      type: 'artifact/failed'
      payload: {
        message: string
      }
    }
  | {
      type: 'selection/set'
      payload: {
        nodeId: string | null
      }
    }
  | {
      type: 'selection/clear'
    }
  | {
      type: 'filter/toggle-kind'
      payload: {
        kind: string
      }
    }
  | {
      type: 'filter/toggle-crate'
      payload: {
        crate: string
      }
    }
  | {
      type: 'filter/set-all'
      payload: {
        enabled: boolean
      }
    }
  | {
      type: 'filter/set-all-crates'
      payload: {
        enabled: boolean
      }
    }
  | {
      type: 'filter/set-kind'
      payload: {
        kind: string
        enabled: boolean
      }
    }
  | {
      type: 'filter/set-crate'
      payload: {
        crate: string
        enabled: boolean
      }
    }
  | {
      type: 'filter/invert'
    }
  | {
      type: 'filter/invert-crates'
    }
  | {
      type: 'filter/isolate-kind'
      payload: {
        kind: string
      }
    }
  | {
      type: 'filter/isolate-crate'
      payload: {
        crate: string
      }
    }
  | {
      type: 'ui/theme-set'
      payload: {
        theme: ThemeMode
      }
    }
  | {
      type: 'ui/theme-toggle'
    }

export interface RelationSummaryItem {
  edgeKind: GraphEdge['kind']
  relationLabel: string
  sourceContext: string
  peerId: string
  peerKind: string
}

export interface InspectorViewModel {
  node: GraphNode
  item: RustItem | null
  location: {
    file: string
    line: number
    col: number
  } | null
  relations: RelationSummaryItem[]
  relationCountByLabel: Record<string, number>
  warnings: WarningItem[]
}

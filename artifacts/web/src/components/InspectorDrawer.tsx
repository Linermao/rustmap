import { ArrowRight, ChevronLeft, Copy, ExternalLink, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { InspectorViewModel } from '../app/types'
import { buildVscodeFileUri, copyLocation, locationToClipboardText } from '../lib/code-jump'
import { buttonVariants, iconButtonVariants, panelVariants } from '../styles/ui.styles'
import { inspectorTw } from '../styles/inspector.styles'
import { cn } from '../lib/cn'

interface InspectorDrawerProps {
  open: boolean
  viewModel: InspectorViewModel | null
  canGoBack: boolean
  onGoBack: () => void
  onNavigateRelation: (nodeId: string) => void
  onClose: () => void
}

function renderStructDetails(viewModel: InspectorViewModel) {
  if (!viewModel.item || !Array.isArray(viewModel.item.methods)) {
    return null
  }

  if (viewModel.item.methods.length === 0) {
    return <p className="text-[0.75rem] text-[hsl(var(--rm-text-tertiary))]">No methods extracted.</p>
  }

  return (
    <ul className={inspectorTw.list}>
      {viewModel.item.methods.map((method) => (
        <li className={inspectorTw.listItem} key={`${method.name}-${method.trait_id ?? 'inherent'}`}>
          <span
            className="block overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[0.72rem] text-[hsl(var(--rm-text))]"
            title={method.name}
          >
            {method.name}
          </span>
          <span
            className="mt-1 block overflow-hidden text-ellipsis whitespace-nowrap text-[0.68rem] uppercase tracking-[0.08em] text-[hsl(var(--rm-text-tertiary))]"
            title={method.source ?? 'inherent'}
          >
            {method.source ?? 'inherent'}
          </span>
          {method.trait_id ? (
            <p
              className="mt-1 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[0.68rem] text-[hsl(var(--rm-text-tertiary))]"
              title={method.trait_id}
            >
              {method.trait_id}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function renderEnumDetails(viewModel: InspectorViewModel) {
  if (!viewModel.item || !Array.isArray(viewModel.item.enum_variants)) {
    return null
  }

  if (viewModel.item.enum_variants.length === 0) {
    return <p className="text-[0.75rem] text-[hsl(var(--rm-text-tertiary))]">No enum variants extracted.</p>
  }

  return (
    <ul className={inspectorTw.list}>
      {viewModel.item.enum_variants.map((variant) => (
        <li className={inspectorTw.listItem} key={variant.name}>
          <span
            className="block overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[0.72rem] text-[hsl(var(--rm-text))]"
            title={variant.name}
          >
            {variant.name}
          </span>
          <span
            className="mt-1 block overflow-hidden text-ellipsis whitespace-nowrap text-[0.68rem] uppercase tracking-[0.08em] text-[hsl(var(--rm-text-tertiary))]"
            title={variant.kind}
          >
            {variant.kind}
          </span>
        </li>
      ))}
    </ul>
  )
}

function renderTraitDetails(viewModel: InspectorViewModel) {
  if (!viewModel.item || !Array.isArray(viewModel.item.trait_methods)) {
    return null
  }

  if (viewModel.item.trait_methods.length === 0) {
    return <p className="text-[0.75rem] text-[hsl(var(--rm-text-tertiary))]">No trait methods extracted.</p>
  }

  return (
    <ul className={inspectorTw.list}>
      {viewModel.item.trait_methods.map((methodName) => (
        <li className={inspectorTw.listItem} key={methodName}>
          <span
            className="block overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[0.72rem] text-[hsl(var(--rm-text))]"
            title={methodName}
          >
            {methodName}
          </span>
        </li>
      ))}
    </ul>
  )
}

function renderFnSignature(viewModel: InspectorViewModel) {
  if (!viewModel.item?.fn_signature) {
    return null
  }

  const params = viewModel.item.fn_signature.params
  const returnType = viewModel.item.fn_signature.return_type

  return (
    <div className={inspectorTw.signatureGroup}>
      <div className={inspectorTw.signatureRow}>
        <p className={inspectorTw.signatureKey}>Params</p>
        {params.length === 0 ? (
          <p className={inspectorTw.monoLine} title="(none)">
            (none)
          </p>
        ) : (
          <ul className="mt-1 space-y-2">
            {params.map((param, index) => {
              const paramName = param.name ?? `_arg${index + 1}`
              const paramDisplay = `${paramName}: ${param.type_expr}`
              return (
                <li key={`${paramName}-${index}`} className="min-w-0 overflow-hidden">
                  <p className={inspectorTw.signatureValue} title={paramDisplay}>
                    {paramDisplay}
                  </p>
                  {param.type_id ? (
                    <p className={inspectorTw.signatureMeta} title={param.type_id}>
                      {param.type_id}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className={inspectorTw.signatureRow}>
        <p className={inspectorTw.signatureKey}>Return</p>
        {returnType ? (
          <>
            <p className={inspectorTw.signatureValue} title={returnType.type_expr}>
              {returnType.type_expr}
            </p>
            {returnType.type_id ? (
              <p className={inspectorTw.signatureMeta} title={returnType.type_id}>
                {returnType.type_id}
              </p>
            ) : null}
          </>
        ) : (
          <p className={inspectorTw.monoLine} title="()">
            ()
          </p>
        )}
      </div>
    </div>
  )
}

export function InspectorDrawer({
  open,
  viewModel,
  canGoBack,
  onGoBack,
  onNavigateRelation,
  onClose,
}: InspectorDrawerProps) {
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle')

  const location = viewModel?.location ?? null
  const vscodeUri = location ? buildVscodeFileUri(location) : null

  const relationLabelSummary = useMemo(() => {
    if (!viewModel) {
      return []
    }

    return Object.entries(viewModel.relationCountByLabel).sort(([left], [right]) =>
      left.localeCompare(right),
    )
  }, [viewModel])

  const handleCopyLocation = async () => {
    if (!location) {
      return
    }

    try {
      const copied = await copyLocation(location)
      setCopyState(copied ? 'done' : 'failed')
    } catch {
      setCopyState('failed')
    }

    setTimeout(() => {
      setCopyState('idle')
    }, 1500)
  }

  return (
    <aside className={cn(inspectorTw.root, !open && 'pointer-events-none')}>
      <header className={inspectorTw.header}>
        <div className={inspectorTw.titleWrap}>
          <p className={inspectorTw.title}>{viewModel?.node.label ?? 'Inspector'}</p>
          <p className={inspectorTw.subtitle}>{viewModel?.node.kind ?? 'No active node'}</p>
        </div>
        <div className={inspectorTw.headerActions}>
          <button
            type="button"
            onClick={onGoBack}
            disabled={!canGoBack}
            className={cn(iconButtonVariants({ variant: 'ghost' }))}
            aria-label="Go back in relation history"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className={cn(iconButtonVariants({ variant: 'ghost' }))}
            aria-label="Close inspector"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className={inspectorTw.body}>
        {!viewModel ? (
          <section className={cn(panelVariants({ tone: 'muted' }), 'px-3 py-3')}>
            <p className="text-[0.8rem] text-[hsl(var(--rm-text-secondary))]">
              Select a node to inspect metadata, relation context, and source location.
            </p>
          </section>
        ) : (
          <>
            <section className={inspectorTw.section}>
              <p className={inspectorTw.sectionTitle}>Source</p>
              {location ? (
                <div className="space-y-2">
                  <div className={inspectorTw.monoBlock}>
                    <p
                      className={inspectorTw.monoLine}
                      title={locationToClipboardText(location)}
                    >
                      {locationToClipboardText(location)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={vscodeUri ?? '#'}
                      className={cn(buttonVariants({ variant: 'surface' }))}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open in VS Code
                    </a>
                    <button
                      type="button"
                      onClick={handleCopyLocation}
                      className={cn(buttonVariants({ variant: 'surface' }))}
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {copyState === 'done'
                        ? 'Copied'
                        : copyState === 'failed'
                          ? 'Copy failed'
                          : 'Copy path'}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-[0.75rem] text-[hsl(var(--rm-text-tertiary))]">
                  This node does not expose source path/span metadata.
                </p>
              )}
            </section>

            <section className={inspectorTw.section}>
              <p className={inspectorTw.sectionTitle}>Downstream Relations</p>
              {relationLabelSummary.length === 0 ? (
                <p className="text-[0.75rem] text-[hsl(var(--rm-text-tertiary))]">No direct relation.</p>
              ) : (
                <div className="mb-2 flex flex-wrap gap-2">
                  {relationLabelSummary.map(([label, count]) => (
                    <span
                      key={label}
                      title={`${label} ${count}`}
                      className="inline-flex rounded-full border border-[hsl(var(--rm-border))] bg-[hsl(var(--rm-surface-muted))] px-2 py-1 text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-[hsl(var(--rm-text-secondary))]"
                    >
                      {label} {count}
                    </span>
                  ))}
                </div>
              )}

              <ul className={inspectorTw.list}>
                {viewModel.relations.slice(0, 12).map((relation, index) => (
                  <li key={`${relation.peerId}-${relation.edgeKind}-${index}`} className="min-w-0 overflow-hidden">
                    <button
                      type="button"
                      className={inspectorTw.relationCard}
                      disabled={relation.peerKind === 'unknown'}
                      onClick={() => {
                        onNavigateRelation(relation.peerId)
                      }}
                      title={relation.peerKind === 'unknown' ? 'Target node is unavailable' : relation.peerId}
                    >
                      <div className={inspectorTw.relationCardTop}>
                        <p className={inspectorTw.relationTitle} title={relation.relationLabel}>
                          {relation.relationLabel}
                        </p>
                        <span className={inspectorTw.relationJumpHint}>
                          {relation.peerKind === 'unknown' ? 'N/A' : 'Jump'}
                          {relation.peerKind === 'unknown' ? null : <ArrowRight className="h-3 w-3" />}
                        </span>
                      </div>
                      <p
                        className="overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[0.68rem] text-[hsl(var(--rm-text-secondary))]"
                        title={`${relation.peerId} (${relation.peerKind})`}
                      >
                        {relation.peerId} ({relation.peerKind})
                      </p>
                      <p
                        className="mt-1 overflow-hidden text-ellipsis whitespace-nowrap text-[0.66rem] uppercase tracking-[0.08em] text-[hsl(var(--rm-text-tertiary))]"
                        title={relation.sourceContext}
                      >
                        {relation.sourceContext}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            {viewModel.node.kind === 'struct' ? (
              <section className={inspectorTw.section}>
                <p className={inspectorTw.sectionTitle}>Struct Methods</p>
                {renderStructDetails(viewModel)}
              </section>
            ) : null}

            {viewModel.node.kind === 'enum' ? (
              <section className={inspectorTw.section}>
                <p className={inspectorTw.sectionTitle}>Enum Variants</p>
                {renderEnumDetails(viewModel)}
              </section>
            ) : null}

            {viewModel.node.kind === 'trait' ? (
              <section className={inspectorTw.section}>
                <p className={inspectorTw.sectionTitle}>Trait Methods</p>
                {renderTraitDetails(viewModel)}
              </section>
            ) : null}

            {viewModel.node.kind === 'fn' ? (
              <section className={inspectorTw.section}>
                <p className={inspectorTw.sectionTitle}>Function Signature</p>
                {renderFnSignature(viewModel) ?? (
                  <p className="text-[0.75rem] text-[hsl(var(--rm-text-tertiary))]">
                    No function signature metadata.
                  </p>
                )}
              </section>
            ) : null}

            {viewModel.warnings.length > 0 ? (
              <section className={inspectorTw.section}>
                <p className={inspectorTw.sectionTitle}>Node Warnings</p>
                <ul className={inspectorTw.list}>
                  {viewModel.warnings.map((warning, index) => (
                    <li className={inspectorTw.listItem} key={`${warning.message}-${index}`}>
                      <p
                        className="overflow-hidden text-ellipsis whitespace-nowrap text-[0.72rem] leading-5 text-[hsl(var(--rm-text-secondary))]"
                        title={`[${warning.severity}] ${warning.message}`}
                      >
                        [{warning.severity}] {warning.message}
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>
    </aside>
  )
}

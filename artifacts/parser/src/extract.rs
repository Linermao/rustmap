use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use proc_macro2::Span;
use syn::spanned::Spanned;

use crate::error::AppError;
use crate::model::{
    CrateView, EnumVariantView, FnParamView, FnSignatureView, FnTypeView, GraphEdge, GraphEdgeRef,
    GraphIndex, GraphNode, ImplDetail, ItemView, MethodView, ModuleView, RustMapOutput, SourceSpan,
    VariantFieldView, WarningItem, WorkspaceInfo,
};
use crate::workspace::WorkspaceSnapshot;

#[derive(Debug)]
struct NodeBuilder {
    item: ItemView,
    inherent_methods: BTreeSet<String>,
    trait_method_impls: BTreeMap<String, BTreeSet<String>>,
    trait_methods: BTreeSet<String>,
    impl_details: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
struct UseSpec {
    raw_path: String,
    alias: Option<String>,
    location: String,
}

#[derive(Debug, Default, Clone)]
struct ModuleState {
    file: Option<String>,
    node_ids: Vec<String>,
    uses: Vec<UseSpec>,
}

#[derive(Debug, Clone)]
struct TraitInheritPending {
    source_trait_id: String,
    target_raw_path: String,
    module_path: String,
    crate_name: String,
    location: String,
}

#[derive(Debug, Clone)]
struct ImplPending {
    self_ty_raw: String,
    trait_raw: Option<String>,
    methods: Vec<String>,
    module_path: String,
    crate_name: String,
    location: String,
}

pub fn extract_workspace(snapshot: &WorkspaceSnapshot) -> Result<RustMapOutput, AppError> {
    let workspace_member_names = snapshot
        .members
        .iter()
        .map(|m| m.name.clone())
        .collect::<HashSet<_>>();

    let mut nodes: BTreeMap<String, NodeBuilder> = BTreeMap::new();
    let mut modules: BTreeMap<String, ModuleState> = BTreeMap::new();
    let mut trait_inherit_pending: Vec<TraitInheritPending> = Vec::new();
    let mut impl_pending: Vec<ImplPending> = Vec::new();
    let mut warnings: Vec<WarningItem> = Vec::new();

    for member in &snapshot.members {
        if member.rust_files.is_empty() {
            continue;
        }
        for file in &member.rust_files {
            let src = fs::read_to_string(file).map_err(|source| AppError::Io {
                path: file.clone(),
                source,
            })?;
            validate_with_rust_analyzer(file, &src)?;

            let parsed = syn::parse_file(&src).map_err(|err| AppError::ParseFile {
                path: file.clone(),
                message: err.to_string(),
            })?;
            let module_segments = module_segments_from_file(&member.src_dir, file)?;
            visit_items(
                &member.name,
                &module_segments,
                file,
                &parsed.items,
                &mut nodes,
                &mut modules,
                &mut trait_inherit_pending,
                &mut impl_pending,
                &mut warnings,
            );
        }
    }

    let symbol_ids = nodes.keys().cloned().collect::<HashSet<_>>();
    let mut name_index: HashMap<String, Vec<String>> = HashMap::new();
    for id in nodes.keys() {
        let short = id.rsplit("::").next().unwrap_or(id).to_string();
        name_index.entry(short).or_default().push(id.clone());
    }

    let mut edges = HashSet::<(String, String, String, String)>::new();

    let mut module_imports: HashMap<String, HashMap<String, String>> = HashMap::new();
    for (module_path, module_state) in &modules {
        let crate_name = crate_from_module_path(module_path);
        let imports = module_imports.entry(module_path.clone()).or_default();
        for use_spec in &module_state.uses {
            match resolve_symbol(
                &use_spec.raw_path,
                module_path,
                &crate_name,
                imports,
                &symbol_ids,
                &name_index,
                &workspace_member_names,
            ) {
                Some(target_id) => {
                    let alias = use_spec
                        .alias
                        .clone()
                        .unwrap_or_else(|| last_segment(&use_spec.raw_path).to_string());
                    imports.insert(alias, target_id.clone());

                    for src in &module_state.node_ids {
                        if src != &target_id {
                            edges.insert((
                                "use".to_string(),
                                src.clone(),
                                target_id.clone(),
                                "module_use".to_string(),
                            ));
                        }
                    }
                }
                None => warnings.push(warning(
                    "unresolved_use",
                    format!("cannot resolve use path `{}`", use_spec.raw_path),
                    Some(use_spec.location.clone()),
                )),
            }
        }
    }

    for pending in trait_inherit_pending {
        let imports = module_imports
            .get(&pending.module_path)
            .cloned()
            .unwrap_or_default();
        match resolve_symbol(
            &pending.target_raw_path,
            &pending.module_path,
            &pending.crate_name,
            &imports,
            &symbol_ids,
            &name_index,
            &workspace_member_names,
        ) {
            Some(target_id) => {
                edges.insert((
                    "inherit".to_string(),
                    pending.source_trait_id.clone(),
                    target_id,
                    "supertrait".to_string(),
                ));
            }
            None => warnings.push(warning(
                "unresolved_inherit",
                format!("cannot resolve supertrait `{}`", pending.target_raw_path),
                Some(pending.location),
            )),
        }
    }

    for pending in impl_pending {
        let imports = module_imports
            .get(&pending.module_path)
            .cloned()
            .unwrap_or_default();
        let self_id = resolve_symbol(
            &pending.self_ty_raw,
            &pending.module_path,
            &pending.crate_name,
            &imports,
            &symbol_ids,
            &name_index,
            &workspace_member_names,
        );
        let Some(self_id) = self_id else {
            warnings.push(warning(
                "unresolved_impl_target",
                format!("cannot resolve impl target `{}`", pending.self_ty_raw),
                Some(pending.location),
            ));
            continue;
        };

        if let Some(node) = nodes.get_mut(&self_id)
            && pending.trait_raw.is_none()
        {
            for method in &pending.methods {
                node.inherent_methods.insert(method.clone());
            }
        }

        if let Some(trait_raw) = &pending.trait_raw {
            match resolve_symbol(
                trait_raw,
                &pending.module_path,
                &pending.crate_name,
                &imports,
                &symbol_ids,
                &name_index,
                &workspace_member_names,
            ) {
                Some(trait_id) => {
                    if let Some(node) = nodes.get_mut(&self_id) {
                        node.impl_details
                            .insert(trait_id.clone(), trait_raw.clone());
                        for method in &pending.methods {
                            node.trait_method_impls
                                .entry(trait_id.clone())
                                .or_default()
                                .insert(method.clone());
                        }
                    }
                    edges.insert((
                        "impl".to_string(),
                        self_id.clone(),
                        trait_id,
                        "trait_impl".to_string(),
                    ));
                }
                None => warnings.push(warning(
                    "unresolved_impl_trait",
                    format!("cannot resolve trait `{trait_raw}` in impl block"),
                    Some(pending.location),
                )),
            }
        }
    }

    for node in nodes.values_mut() {
        let Some(sig) = node.item.fn_signature.as_mut() else {
            continue;
        };

        let imports = module_imports
            .get(&node.item.container)
            .cloned()
            .unwrap_or_default();

        for param in &mut sig.params {
            if let Some(raw) = &param.target_hint {
                param.type_id = resolve_symbol(
                    raw,
                    &node.item.container,
                    &crate_from_module_path(&node.item.container),
                    &imports,
                    &symbol_ids,
                    &name_index,
                    &workspace_member_names,
                );
            }
        }

        if let Some(ret) = sig.return_type.as_mut()
            && let Some(raw) = &ret.target_hint
        {
            ret.type_id = resolve_symbol(
                raw,
                &node.item.container,
                &crate_from_module_path(&node.item.container),
                &imports,
                &symbol_ids,
                &name_index,
                &workspace_member_names,
            );
        }
    }

    let finalized_items = finalize_items(nodes);
    let graph_index = build_graph_index(&finalized_items, edges);
    let crates = build_crate_views(&snapshot.members, &modules, &finalized_items);

    Ok(RustMapOutput {
        workspace: WorkspaceInfo {
            root: snapshot.root.display().to_string(),
            members: snapshot.members.iter().map(|m| m.name.clone()).collect(),
        },
        dependencies: snapshot.dependencies.clone(),
        crates,
        graph_index,
        warnings,
    })
}

fn validate_with_rust_analyzer(path: &Path, source: &str) -> Result<(), AppError> {
    let parse = ra_ap_syntax::SourceFile::parse(source, ra_ap_syntax::Edition::CURRENT);
    let errors = parse.errors();
    if errors.is_empty() {
        return Ok(());
    }
    let msg = errors
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("; ");
    Err(AppError::ParseFile {
        path: path.to_path_buf(),
        message: format!("rust-analyzer parse errors: {msg}"),
    })
}

#[allow(clippy::too_many_arguments)]
fn visit_items(
    crate_name: &str,
    module_segments: &[String],
    file_path: &Path,
    items: &[syn::Item],
    nodes: &mut BTreeMap<String, NodeBuilder>,
    modules: &mut BTreeMap<String, ModuleState>,
    trait_inherit_pending: &mut Vec<TraitInheritPending>,
    impl_pending: &mut Vec<ImplPending>,
    warnings: &mut Vec<WarningItem>,
) {
    let module_path = to_module_path(crate_name, module_segments);
    let module_state = modules.entry(module_path.clone()).or_default();
    if module_state.file.is_none() {
        module_state.file = Some(file_path.display().to_string());
    }

    for item in items {
        match item {
            syn::Item::Struct(s) => {
                let item_view = make_item_view(
                    "struct",
                    &module_path,
                    &s.ident.to_string(),
                    file_path,
                    s.span(),
                );
                modules
                    .entry(module_path.clone())
                    .or_default()
                    .node_ids
                    .push(item_view.id.clone());
                nodes.insert(item_view.id.clone(), new_node_builder(item_view));
            }
            syn::Item::Enum(e) => {
                let mut item_view = make_item_view(
                    "enum",
                    &module_path,
                    &e.ident.to_string(),
                    file_path,
                    e.span(),
                );
                item_view.enum_variants = enum_variants_from_syn(e);
                modules
                    .entry(module_path.clone())
                    .or_default()
                    .node_ids
                    .push(item_view.id.clone());
                nodes.insert(item_view.id.clone(), new_node_builder(item_view));
            }
            syn::Item::Trait(t) => {
                let mut item_view = make_item_view(
                    "trait",
                    &module_path,
                    &t.ident.to_string(),
                    file_path,
                    t.span(),
                );
                item_view.trait_methods = t
                    .items
                    .iter()
                    .filter_map(|item| match item {
                        syn::TraitItem::Fn(method) => Some(method.sig.ident.to_string()),
                        _ => None,
                    })
                    .collect();
                let node_id = item_view.id.clone();
                modules
                    .entry(module_path.clone())
                    .or_default()
                    .node_ids
                    .push(node_id.clone());
                nodes.insert(node_id.clone(), new_node_builder(item_view));

                for bound in &t.supertraits {
                    if let syn::TypeParamBound::Trait(tb) = bound {
                        trait_inherit_pending.push(TraitInheritPending {
                            source_trait_id: node_id.clone(),
                            target_raw_path: path_to_string(&tb.path),
                            module_path: module_path.clone(),
                            crate_name: crate_name.to_string(),
                            location: format!(
                                "{}:{}",
                                file_path.display(),
                                tb.path.span().start().line
                            ),
                        });
                    }
                }
            }
            syn::Item::Fn(f) => {
                let mut item_view = make_item_view(
                    "fn",
                    &module_path,
                    &f.sig.ident.to_string(),
                    file_path,
                    f.span(),
                );
                item_view.fn_signature = Some(fn_signature_from_syn(f));
                modules
                    .entry(module_path.clone())
                    .or_default()
                    .node_ids
                    .push(item_view.id.clone());
                nodes.insert(item_view.id.clone(), new_node_builder(item_view));
            }
            syn::Item::Type(t) => {
                let item_view = make_item_view(
                    "type",
                    &module_path,
                    &t.ident.to_string(),
                    file_path,
                    t.span(),
                );
                modules
                    .entry(module_path.clone())
                    .or_default()
                    .node_ids
                    .push(item_view.id.clone());
                nodes.insert(item_view.id.clone(), new_node_builder(item_view));
            }
            syn::Item::Const(c) => {
                let item_view = make_item_view(
                    "const",
                    &module_path,
                    &c.ident.to_string(),
                    file_path,
                    c.span(),
                );
                modules
                    .entry(module_path.clone())
                    .or_default()
                    .node_ids
                    .push(item_view.id.clone());
                nodes.insert(item_view.id.clone(), new_node_builder(item_view));
            }
            syn::Item::Static(s) => {
                let item_view = make_item_view(
                    "static",
                    &module_path,
                    &s.ident.to_string(),
                    file_path,
                    s.span(),
                );
                modules
                    .entry(module_path.clone())
                    .or_default()
                    .node_ids
                    .push(item_view.id.clone());
                nodes.insert(item_view.id.clone(), new_node_builder(item_view));
            }
            syn::Item::Use(u) => {
                let mut entries = Vec::new();
                collect_use_specs(&u.tree, String::new(), &mut entries);
                for (raw_path, alias) in entries {
                    modules
                        .entry(module_path.clone())
                        .or_default()
                        .uses
                        .push(UseSpec {
                            raw_path,
                            alias,
                            location: format!("{}:{}", file_path.display(), u.span().start().line),
                        });
                }
            }
            syn::Item::Impl(i) => {
                let Some(self_ty_raw) = type_to_string(i.self_ty.as_ref()) else {
                    warnings.push(warning(
                        "unsupported_impl_type",
                        "unsupported impl self type, skipping impl block".to_string(),
                        Some(format!("{}:{}", file_path.display(), i.span().start().line)),
                    ));
                    continue;
                };
                let trait_raw = i
                    .trait_
                    .as_ref()
                    .map(|(_, path, _)| path_to_string(path))
                    .filter(|s| !s.is_empty());
                let methods = i
                    .items
                    .iter()
                    .filter_map(|it| match it {
                        syn::ImplItem::Fn(f) => Some(f.sig.ident.to_string()),
                        _ => None,
                    })
                    .collect::<Vec<_>>();
                impl_pending.push(ImplPending {
                    self_ty_raw,
                    trait_raw,
                    methods,
                    module_path: module_path.clone(),
                    crate_name: crate_name.to_string(),
                    location: format!("{}:{}", file_path.display(), i.span().start().line),
                });
            }
            syn::Item::Mod(m) => {
                let mut nested_segments = module_segments.to_vec();
                nested_segments.push(m.ident.to_string());
                let nested_path = to_module_path(crate_name, &nested_segments);
                modules.entry(nested_path.clone()).or_default().file =
                    Some(file_path.display().to_string());

                if let Some((_, nested_items)) = &m.content {
                    visit_items(
                        crate_name,
                        &nested_segments,
                        file_path,
                        nested_items,
                        nodes,
                        modules,
                        trait_inherit_pending,
                        impl_pending,
                        warnings,
                    );
                }
            }
            _ => {}
        }
    }
}

fn new_node_builder(item: ItemView) -> NodeBuilder {
    NodeBuilder {
        item,
        inherent_methods: BTreeSet::new(),
        trait_method_impls: BTreeMap::new(),
        trait_methods: BTreeSet::new(),
        impl_details: BTreeMap::new(),
    }
}

fn make_item_view(
    kind: &str,
    module_path: &str,
    name: &str,
    file_path: &Path,
    span: Span,
) -> ItemView {
    let id = if module_path.is_empty() {
        name.to_string()
    } else {
        format!("{module_path}::{name}")
    };

    ItemView {
        id: id.clone(),
        kind: kind.to_string(),
        name: name.to_string(),
        container: module_path.to_string(),
        file: file_path.display().to_string(),
        span: span_to_source(span),
        enum_variants: Vec::new(),
        methods: Vec::new(),
        trait_methods: Vec::new(),
        impl_details: Vec::new(),
        fn_signature: None,
    }
}

fn finalize_items(nodes: BTreeMap<String, NodeBuilder>) -> BTreeMap<String, ItemView> {
    let mut out = BTreeMap::new();
    for (id, mut node) in nodes {
        let mut item = node.item;
        if !item.trait_methods.is_empty() {
            node.trait_methods
                .extend(item.trait_methods.iter().cloned());
        }
        let mut methods = Vec::<MethodView>::new();
        for name in node.inherent_methods {
            methods.push(MethodView {
                name,
                source: "inherent".to_string(),
                trait_id: None,
            });
        }
        for (trait_id, names) in node.trait_method_impls {
            for name in names {
                methods.push(MethodView {
                    name,
                    source: "trait".to_string(),
                    trait_id: Some(trait_id.clone()),
                });
            }
        }
        methods.sort_by(|a, b| {
            (
                a.name.as_str(),
                a.source.as_str(),
                a.trait_id.as_deref().unwrap_or(""),
            )
                .cmp(&(
                    b.name.as_str(),
                    b.source.as_str(),
                    b.trait_id.as_deref().unwrap_or(""),
                ))
        });
        item.methods = methods;
        item.trait_methods = node.trait_methods.into_iter().collect();
        item.impl_details = node
            .impl_details
            .into_iter()
            .map(|(trait_id, trait_path)| ImplDetail {
                trait_id,
                trait_path,
            })
            .collect();
        out.insert(id, item);
    }
    out
}

fn build_graph_index(
    items: &BTreeMap<String, ItemView>,
    edge_set: HashSet<(String, String, String, String)>,
) -> GraphIndex {
    let mut nodes = Vec::new();
    let mut by_kind: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut by_container: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for item in items.values() {
        nodes.push(GraphNode {
            id: item.id.clone(),
            kind: item.kind.clone(),
            label: item.name.clone(),
        });
        by_kind
            .entry(item.kind.clone())
            .or_default()
            .push(item.id.clone());
        by_container
            .entry(item.container.clone())
            .or_default()
            .push(item.id.clone());
    }
    for values in by_kind.values_mut() {
        values.sort();
        values.dedup();
    }
    for values in by_container.values_mut() {
        values.sort();
        values.dedup();
    }

    let mut by_edge_kind: BTreeMap<String, Vec<GraphEdgeRef>> = BTreeMap::new();
    let mut edges = edge_set
        .into_iter()
        .map(|(kind, from, to, source_context)| {
            by_edge_kind
                .entry(kind.clone())
                .or_default()
                .push(GraphEdgeRef {
                    from: from.clone(),
                    to: to.clone(),
                });
            GraphEdge {
                kind,
                from,
                to,
                source_context,
            }
        })
        .collect::<Vec<_>>();
    edges.sort_by(|a, b| {
        (
            a.kind.as_str(),
            a.from.as_str(),
            a.to.as_str(),
            a.source_context.as_str(),
        )
            .cmp(&(
                b.kind.as_str(),
                b.from.as_str(),
                b.to.as_str(),
                b.source_context.as_str(),
            ))
    });
    for refs in by_edge_kind.values_mut() {
        refs.sort_by(|a, b| {
            (a.from.as_str(), a.to.as_str()).cmp(&(b.from.as_str(), b.to.as_str()))
        });
        refs.dedup_by(|a, b| a.from == b.from && a.to == b.to);
    }

    GraphIndex {
        nodes,
        edges,
        by_kind,
        by_container,
        by_edge_kind,
    }
}

fn build_crate_views(
    members: &[crate::workspace::WorkspaceMember],
    modules: &BTreeMap<String, ModuleState>,
    items: &BTreeMap<String, ItemView>,
) -> Vec<CrateView> {
    let mut out = Vec::new();
    for member in members {
        let crate_name = member.name.clone();
        let mut module_paths = modules
            .keys()
            .filter(|path| crate_from_module_path(path) == crate_name)
            .cloned()
            .collect::<Vec<_>>();
        if !module_paths.iter().any(|p| p == &crate_name) {
            module_paths.push(crate_name.clone());
        }
        module_paths.sort();
        module_paths.dedup();

        let root = build_module_tree(&crate_name, &module_paths, modules, items);
        out.push(CrateView {
            name: crate_name,
            modules: vec![root],
        });
    }
    out
}

fn build_module_tree(
    current: &str,
    all_paths: &[String],
    modules: &BTreeMap<String, ModuleState>,
    items: &BTreeMap<String, ItemView>,
) -> ModuleView {
    let state = modules.get(current);
    let mut module_items = Vec::new();
    if let Some(state) = state {
        for node_id in &state.node_ids {
            if let Some(item) = items.get(node_id) {
                module_items.push(item.clone());
            }
        }
        module_items.sort_by(|a, b| a.id.cmp(&b.id));
    }

    let mut children = all_paths
        .iter()
        .filter(|path| parent_module(path).as_deref() == Some(current))
        .cloned()
        .collect::<Vec<_>>();
    children.sort();
    children.dedup();

    let modules = children
        .iter()
        .map(|child| build_module_tree(child, all_paths, modules, items))
        .collect::<Vec<_>>();

    let file = state.and_then(|s| s.file.clone());
    ModuleView {
        path: current.to_string(),
        file,
        items: module_items,
        modules,
    }
}

fn parent_module(path: &str) -> Option<String> {
    let mut segs = path.split("::").collect::<Vec<_>>();
    if segs.len() <= 1 {
        return None;
    }
    segs.pop();
    Some(segs.join("::"))
}

fn crate_from_module_path(module_path: &str) -> String {
    module_path
        .split("::")
        .next()
        .map(ToString::to_string)
        .unwrap_or_default()
}

fn module_segments_from_file(src_dir: &Path, file_path: &Path) -> Result<Vec<String>, AppError> {
    let rel = file_path.strip_prefix(src_dir).map_err(|_| {
        AppError::Extract(format!(
            "failed to compute module path for file {}",
            file_path.display()
        ))
    })?;

    let mut segments = rel
        .parent()
        .map(|parent| {
            parent
                .components()
                .map(|c| c.as_os_str().to_string_lossy().to_string())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let Some(file_name) = rel.file_name().map(|s| s.to_string_lossy().to_string()) else {
        return Err(AppError::Extract(format!(
            "invalid rust file path {}",
            file_path.display()
        )));
    };
    if file_name != "lib.rs" && file_name != "main.rs" && file_name != "mod.rs" {
        let stem = PathBuf::from(file_name)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .ok_or_else(|| AppError::Extract("invalid module file stem".to_string()))?;
        segments.push(stem);
    }
    Ok(segments)
}

fn to_module_path(crate_name: &str, module_segments: &[String]) -> String {
    if module_segments.is_empty() {
        return crate_name.to_string();
    }
    format!("{crate_name}::{}", module_segments.join("::"))
}

fn span_to_source(span: Span) -> SourceSpan {
    let start = span.start();
    let end = span.end();
    SourceSpan {
        start_line: start.line,
        start_col: start.column,
        end_line: end.line,
        end_col: end.column,
    }
}

fn enum_variants_from_syn(item: &syn::ItemEnum) -> Vec<EnumVariantView> {
    item.variants
        .iter()
        .map(|variant| {
            let (kind, fields) = match &variant.fields {
                syn::Fields::Unit => ("unit".to_string(), Vec::new()),
                syn::Fields::Unnamed(fields) => (
                    "tuple".to_string(),
                    fields
                        .unnamed
                        .iter()
                        .map(|f| VariantFieldView {
                            name: None,
                            ty: type_expr_to_string(&f.ty),
                        })
                        .collect::<Vec<_>>(),
                ),
                syn::Fields::Named(fields) => (
                    "struct".to_string(),
                    fields
                        .named
                        .iter()
                        .map(|f| VariantFieldView {
                            name: f.ident.as_ref().map(ToString::to_string),
                            ty: type_expr_to_string(&f.ty),
                        })
                        .collect::<Vec<_>>(),
                ),
            };
            EnumVariantView {
                name: variant.ident.to_string(),
                kind,
                fields,
            }
        })
        .collect()
}

fn fn_signature_from_syn(item: &syn::ItemFn) -> FnSignatureView {
    let params = item
        .sig
        .inputs
        .iter()
        .filter_map(|arg| match arg {
            syn::FnArg::Receiver(_) => None,
            syn::FnArg::Typed(pat) => {
                let name = match pat.pat.as_ref() {
                    syn::Pat::Ident(ident) => Some(ident.ident.to_string()),
                    _ => None,
                };
                Some(FnParamView {
                    name,
                    type_expr: type_expr_to_string(&pat.ty),
                    type_id: None,
                    target_hint: type_symbol_hint_from_syn(&pat.ty),
                })
            }
        })
        .collect::<Vec<_>>();

    let return_type = match &item.sig.output {
        syn::ReturnType::Default => None,
        syn::ReturnType::Type(_, ty) => Some(FnTypeView {
            type_expr: type_expr_to_string(ty),
            type_id: None,
            target_hint: type_symbol_hint_from_syn(ty),
        }),
    };

    FnSignatureView {
        params,
        return_type,
    }
}

fn path_to_string(path: &syn::Path) -> String {
    path.segments
        .iter()
        .map(|seg| seg.ident.to_string())
        .collect::<Vec<_>>()
        .join("::")
}

fn type_to_string(ty: &syn::Type) -> Option<String> {
    type_symbol_hint_from_syn(ty)
}

fn type_expr_to_string(ty: &syn::Type) -> String {
    match ty {
        syn::Type::Path(tp) => path_to_string(&tp.path),
        syn::Type::Reference(r) => format!("&{}", type_expr_to_string(&r.elem)),
        syn::Type::ImplTrait(it) => {
            let bounds = it
                .bounds
                .iter()
                .filter_map(|b| match b {
                    syn::TypeParamBound::Trait(tb) => Some(path_to_string(&tb.path)),
                    _ => None,
                })
                .collect::<Vec<_>>();
            if bounds.is_empty() {
                "impl _".to_string()
            } else {
                format!("impl {}", bounds.join(" + "))
            }
        }
        syn::Type::Tuple(t) => {
            let elems = t
                .elems
                .iter()
                .map(type_expr_to_string)
                .collect::<Vec<_>>()
                .join(", ");
            format!("({elems})")
        }
        _ => "unsupported".to_string(),
    }
}

fn type_symbol_hint_from_syn(ty: &syn::Type) -> Option<String> {
    match ty {
        syn::Type::Path(tp) => Some(path_to_string(&tp.path)),
        syn::Type::Reference(r) => type_symbol_hint_from_syn(&r.elem),
        syn::Type::Paren(p) => type_symbol_hint_from_syn(&p.elem),
        syn::Type::Group(g) => type_symbol_hint_from_syn(&g.elem),
        syn::Type::ImplTrait(it) => it.bounds.iter().find_map(|bound| match bound {
            syn::TypeParamBound::Trait(tb) => Some(path_to_string(&tb.path)),
            _ => None,
        }),
        _ => None,
    }
}

fn collect_use_specs(tree: &syn::UseTree, prefix: String, out: &mut Vec<(String, Option<String>)>) {
    match tree {
        syn::UseTree::Path(p) => {
            let next = if prefix.is_empty() {
                p.ident.to_string()
            } else {
                format!("{prefix}::{}", p.ident)
            };
            collect_use_specs(&p.tree, next, out);
        }
        syn::UseTree::Name(n) => {
            let raw = if prefix.is_empty() {
                n.ident.to_string()
            } else {
                format!("{prefix}::{}", n.ident)
            };
            out.push((raw, None));
        }
        syn::UseTree::Rename(r) => {
            let raw = if prefix.is_empty() {
                r.ident.to_string()
            } else {
                format!("{prefix}::{}", r.ident)
            };
            out.push((raw, Some(r.rename.to_string())));
        }
        syn::UseTree::Group(g) => {
            for tree in &g.items {
                collect_use_specs(tree, prefix.clone(), out);
            }
        }
        syn::UseTree::Glob(_) => {}
    }
}

fn resolve_symbol(
    raw_path: &str,
    module_path: &str,
    crate_name: &str,
    imports: &HashMap<String, String>,
    symbol_ids: &HashSet<String>,
    name_index: &HashMap<String, Vec<String>>,
    workspace_member_names: &HashSet<String>,
) -> Option<String> {
    if raw_path.is_empty() {
        return None;
    }

    let segments = raw_path.split("::").collect::<Vec<_>>();
    if segments.is_empty() {
        return None;
    }

    let mut candidates = Vec::<String>::new();
    if let Some(import_target) = imports.get(segments[0]) {
        if segments.len() == 1 {
            candidates.push(import_target.clone());
        } else {
            candidates.push(format!("{import_target}::{}", segments[1..].join("::")));
        }
    }

    if segments[0] == "crate" {
        if segments.len() > 1 {
            candidates.push(format!("{crate_name}::{}", segments[1..].join("::")));
        } else {
            candidates.push(crate_name.to_string());
        }
    } else if segments[0] == "self" {
        if segments.len() > 1 {
            candidates.push(format!("{module_path}::{}", segments[1..].join("::")));
        } else {
            candidates.push(module_path.to_string());
        }
    } else if segments[0] == "super" {
        let mut parent = module_path.to_string();
        let mut idx = 0usize;
        while idx < segments.len() && segments[idx] == "super" {
            if let Some(p) = parent_module(&parent) {
                parent = p;
            }
            idx += 1;
        }
        if idx < segments.len() {
            candidates.push(format!("{parent}::{}", segments[idx..].join("::")));
        } else {
            candidates.push(parent);
        }
    } else {
        if workspace_member_names.contains(segments[0]) {
            candidates.push(raw_path.to_string());
        }
        candidates.push(format!("{module_path}::{raw_path}"));
        candidates.push(format!("{crate_name}::{raw_path}"));
        candidates.push(raw_path.to_string());
    }

    for cand in candidates {
        if symbol_ids.contains(&cand) {
            return Some(cand);
        }
    }

    if !raw_path.contains("::")
        && let Some(candidates) = name_index.get(raw_path)
        && candidates.len() == 1
    {
        return Some(candidates[0].clone());
    }

    None
}

fn last_segment(path: &str) -> &str {
    path.rsplit("::").next().unwrap_or(path)
}

fn warning(code: &str, message: String, location: Option<String>) -> WarningItem {
    WarningItem {
        code: code.to_string(),
        severity: "warn".to_string(),
        message,
        location,
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use crate::workspace;

    use super::extract_workspace;

    #[test]
    fn extract_fixture_workspace() {
        let snapshot = workspace::load(Path::new("examples/workspace_demo"))
            .expect("workspace snapshot should load");
        let output = extract_workspace(&snapshot).expect("extract should succeed");

        assert_eq!(output.workspace.members.len(), 2);
        assert!(
            output
                .graph_index
                .nodes
                .iter()
                .any(|n| n.kind == "struct" && n.label == "User")
        );
        assert!(
            output.graph_index.edges.iter().any(|e| e.kind == "inherit"),
            "should include trait inherit edge"
        );
        assert!(
            output.graph_index.edges.iter().any(|e| e.kind == "impl"),
            "should include impl edge"
        );
    }
}

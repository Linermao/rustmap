use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn unique_temp_dir(prefix: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock should be after unix epoch")
        .as_nanos();
    std::env::temp_dir().join(format!("{prefix}_{nanos}"))
}

#[test]
fn writes_default_shape_and_overwrites() {
    let fixture = PathBuf::from("examples/workspace_demo");
    let temp = unique_temp_dir("rustmap_phase1");
    fs::create_dir_all(&temp).expect("temp directory should be created");

    let output = temp.join("out.json");
    let first = rustmap::run(&fixture, &output).expect("first run should succeed");
    assert!(output.exists(), "output file should exist");
    assert_eq!(first.workspace.members.len(), 2);
    assert_eq!(
        first
            .graph_index
            .edges
            .iter()
            .filter(|e| e.kind == "call")
            .count(),
        0,
        "phase1 should not emit call edges"
    );

    rustmap::run(&fixture, &output).expect("second run should overwrite output");
    let written = fs::read_to_string(&output).expect("output should be readable");
    let json: serde_json::Value =
        serde_json::from_str(&written).expect("written output should be valid json");
    assert!(json.get("workspace").is_some());
    assert!(json.get("dependencies").is_some());
    assert!(json.get("crates").is_some());
    assert!(json.get("graph_index").is_some());
    assert!(json.get("warnings").is_some());
    assert!(
        json.get("graph_index")
            .and_then(|v| v.get("by_edge_kind"))
            .is_some(),
        "graph_index.by_edge_kind should be present"
    );

    let role_node = first
        .crates
        .iter()
        .flat_map(|c| c.modules.iter())
        .flat_map(|m| m.items.iter())
        .find(|item| item.id == "core_types::Role")
        .expect("enum Role should exist");
    assert_eq!(role_node.kind, "enum");
    assert_eq!(role_node.enum_variants.len(), 2);
    assert!(role_node.enum_variants.iter().any(|v| v.name == "Admin"));
    assert!(role_node.enum_variants.iter().any(|v| v.name == "User"));

    let user_node = first
        .crates
        .iter()
        .flat_map(|c| c.modules.iter())
        .flat_map(|m| m.items.iter())
        .find(|item| item.id == "core_types::User")
        .expect("struct User should exist");
    assert!(user_node.methods.iter().any(|m| {
        m.name == "id" && m.source == "trait" && m.trait_id.as_deref() == Some("core_types::Entity")
    }));
    assert!(user_node.methods.iter().any(|m| {
        m.name == "name"
            && m.source == "trait"
            && m.trait_id.as_deref() == Some("core_types::Named")
    }));

    let free_fn = first
        .crates
        .iter()
        .flat_map(|c| c.modules.iter())
        .flat_map(|m| m.items.iter())
        .find(|item| item.id == "core_types::display_name")
        .expect("free fn display_name should exist");
    let sig = free_fn
        .fn_signature
        .as_ref()
        .expect("free function should include signature");
    assert!(!sig.params.is_empty(), "signature params should be present");
    assert!(
        sig.params
            .iter()
            .any(|p| p.type_id.as_deref() == Some("core_types::Named")),
        "function param should resolve to trait node id"
    );

    assert!(
        first
            .graph_index
            .edges
            .iter()
            .all(|e| !e.source_context.is_empty()),
        "all edges should include source_context"
    );
    assert!(
        first.warnings.iter().all(|w| w.severity == "warn"),
        "warnings should include severity"
    );
    assert!(
        first.graph_index.by_edge_kind.contains_key("impl")
            && first.graph_index.by_edge_kind.contains_key("use")
            && first.graph_index.by_edge_kind.contains_key("inherit"),
        "by_edge_kind should group the known edge kinds"
    );
}

#[test]
fn invalid_input_path_fails() {
    let missing = PathBuf::from("examples/this_does_not_exist");
    let out = unique_temp_dir("rustmap_phase1_fail").join("out.json");
    let err = rustmap::run(&missing, &out).expect_err("missing path should fail");
    let message = err.to_string();
    assert!(
        message.contains("cannot find Cargo.toml"),
        "error should explain missing Cargo.toml"
    );
}

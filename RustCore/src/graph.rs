//! A journal owns its graph. Edges are stored once, on the referring block.
//! Only structural metadata crosses the bridge to build the reverse index.
use crate::references::Anchor;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

pub fn index(request: &Value) -> Option<Value> {
    let nodes = request["nodes"].as_array()?;
    let mut ids = HashSet::new();
    for node in nodes {
        let id = node["id"].as_str()?;
        if id.is_empty() || !ids.insert(id) {
            return None;
        }
    }
    let mut incoming: BTreeMap<&str, Vec<Value>> = BTreeMap::new();
    for node in nodes {
        let from = node["id"].as_str()?;
        let mut seen = HashSet::new();
        for link in node["links"].as_array()? {
            let id = link["id"].as_str()?;
            if id.is_empty() || !seen.insert(id) {
                return None;
            }
            let Some(anchor) = Anchor::parse(&link["target"]) else {
                continue;
            };
            let to = anchor.entry_id;
            if ids.contains(to) && from != to {
                incoming.entry(to).or_default().push(json!({"from":from, "block":id}));
            }
        }
    }
    Some(json!(incoming))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_cycles_and_parallel_edges_without_following_them() {
        let link = |id: &str, to: &str| json!({"id":id,"target":{"entryId":to,"segments":[]}});
        let graph = json!({"nodes":[
            {"id":"a","links":[link("1","b"),link("2","b"),link("3","lost"),link("4","a")]},
            {"id":"b","links":[link("1","a")]}
        ]});
        assert_eq!(index(&graph), Some(json!({
            "a":[{"from":"b","block":"1"}],
            "b":[{"from":"a","block":"1"},{"from":"a","block":"2"}]
        })));
        let mut duplicate = graph;
        duplicate["nodes"][1]["id"] = json!("a");
        assert_eq!(index(&duplicate), None);
    }
}

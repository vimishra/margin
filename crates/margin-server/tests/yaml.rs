//! Front matter is written exactly as js-yaml wrote it (cases recorded by scripts/yaml-fixtures.mjs).
use serde_json::Value;

#[test]
fn dump_matches_js_yaml() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("yaml-cases.json")).unwrap();
    let mut failed = 0;
    for c in &cases {
        let want = c["out"].as_str().unwrap();
        let got = margin_server::yaml::dump(c["data"].as_object().unwrap());
        if got != want {
            failed += 1;
            if failed <= 15 {
                eprintln!("data {}\n want {:?}\n got  {:?}", c["data"], want, got);
            }
        }
    }
    assert_eq!(failed, 0, "{} of {} cases differ", failed, cases.len());
}

#[test]
fn reads_back_what_it_writes() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("yaml-cases.json")).unwrap();
    let mut failed = 0;
    for c in cases.iter().take(3000) {
        let text = margin_server::yaml::dump(c["data"].as_object().unwrap());
        let back = margin_server::yaml::parse(&text).unwrap_or(Value::Null);
        if back["v"] != c["data"]["v"] {
            failed += 1;
            if failed <= 10 {
                eprintln!("{:?} read back as {}", text, back["v"]);
            }
        }
    }
    assert_eq!(failed, 0);
}

#[test]
fn plain_numbers_as_js_yaml_read_them() {
    let v = margin_server::yaml::parse("id: 0123456789\ntitle: '0123'\nn: 0x1F\n").unwrap();
    assert_eq!(v["id"], serde_json::json!(123456789));
    assert_eq!(v["title"], serde_json::json!("0123"));
    assert_eq!(v["n"], serde_json::json!(31));
}

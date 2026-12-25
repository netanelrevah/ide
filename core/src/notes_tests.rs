use super::*;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Notes in a fresh folder named `name`, and how many edits it heard.
fn fresh(name: &str) -> (Notes, Arc<AtomicUsize>) {
    let folder = std::env::temp_dir().join(name);
    let _ = std::fs::remove_dir_all(&folder);
    let heard = Arc::new(AtomicUsize::default());
    let hearing = heard.clone();
    let notes = Notes::new(folder, move |_, _| {
        hearing.fetch_add(1, Ordering::Relaxed);
    });
    (notes, heard)
}

fn edit(value: Value) -> Edit {
    serde_json::from_value(value).unwrap()
}

fn texts(items: &[Item]) -> Vec<&str> {
    items.iter().map(|item| item["text"].as_str().unwrap()).collect()
}

#[test]
fn items_are_added_moved_updated_and_removed_by_id_each_edit_heard() {
    let (notes, heard) = fresh("ide-notes-edits");
    let add = |text: &str, index: Value| {
        let operation = json!({"operation": "add", "fields": {"text": text}, "index": index});
        notes.edit("C:/work/alpha", "snippets", edit(operation)).unwrap()
    };
    add("one", Value::Null);
    add("three", Value::Null);
    let items = add("two", json!(1));
    assert_eq!(texts(&items), ["one", "two", "three"]);
    let id = |at: usize| items[at]["id"].as_str().unwrap().to_owned();
    notes
        .edit(
            "C:/work/alpha",
            "snippets",
            edit(json!({"operation": "move", "id": id(2), "index": 0})),
        )
        .unwrap();
    let update = json!({"operation": "update", "id": id(1), "fields": {"title": "second"}});
    let items = notes.edit("C:/work/alpha", "snippets", edit(update)).unwrap();
    assert_eq!(texts(&items), ["three", "one", "two"]);
    assert_eq!(items[2]["title"], "second");
    notes
        .edit(
            "C:/work/alpha",
            "snippets",
            edit(json!({"operation": "remove", "id": id(0)})),
        )
        .unwrap();
    assert_eq!(
        texts(&notes.read("C:/work/alpha", "snippets").unwrap()),
        ["three", "two"]
    );
    assert!(notes.read("C:/work/beta", "snippets").unwrap().is_empty());
    assert_eq!(heard.load(Ordering::Relaxed), 6);
}

#[test]
fn an_edit_of_a_gone_item_an_unknown_field_or_list_or_a_bad_state_fails_and_changes_nothing() {
    let (notes, heard) = fresh("ide-notes-refused");
    let failed = |list: &str, operation: Value| notes.edit("C:/work/alpha", list, edit(operation)).unwrap_err();
    assert!(failed("snippets", json!({"operation": "remove", "id": "gone"})).contains("no item"));
    assert!(failed("snippets", json!({"operation": "add", "fields": {"title": "t"}})).contains("need a text"));
    assert!(failed("bookmarks", json!({"operation": "add", "fields": {"text": "t"}})).contains("no text"));
    assert!(
        failed(
            "tasks/k",
            json!({"operation": "add", "fields": {"text": "t", "state": "x"}})
        )
        .contains("state")
    );
    assert!(failed("tasks", json!({"operation": "add", "fields": {"text": "t"}})).contains("no list"));
    assert_eq!(heard.load(Ordering::Relaxed), 0);
}

#[test]
fn a_notes_file_that_doesnt_parse_is_an_error_never_written_over() {
    let (notes, _) = fresh("ide-notes-broken");
    std::fs::create_dir_all(&notes.folder).unwrap();
    std::fs::write(notes.file("C:/work/alpha"), "{broken").unwrap();
    let add = json!({"operation": "add", "fields": {"text": "t"}});
    assert!(notes.edit("C:/work/alpha", "snippets", edit(add)).is_err());
    assert_eq!(std::fs::read_to_string(notes.file("C:/work/alpha")).unwrap(), "{broken");
}

#[test]
fn only_an_http_url_opens() {
    assert!(check_url("https://example.com/a?b=c").is_ok());
    assert!(check_url("http://localhost:1420").is_ok());
    for refused in [
        "file:///C:/Windows",
        "javascript:alert(1)",
        "ms-settings:",
        "https://a b",
        "C:/work/a.txt",
    ] {
        assert!(check_url(refused).is_err(), "{refused}");
    }
}

#[test]
fn a_forgotten_list_is_gone_the_others_kept() {
    let (notes, _) = fresh("ide-notes-forget");
    for list in ["tasks/a", "tasks/b"] {
        let add = json!({"operation": "add", "fields": {"text": list}});
        notes.edit("C:/work/alpha", list, edit(add)).unwrap();
    }
    notes.forget("C:/work/alpha", "tasks/a").unwrap();
    assert!(notes.read("C:/work/alpha", "tasks/a").unwrap().is_empty());
    assert_eq!(texts(&notes.read("C:/work/alpha", "tasks/b").unwrap()), ["tasks/b"]);
}

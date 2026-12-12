use super::*;

#[test]
fn an_update_endpoint_is_https_or_http_on_this_machine() {
    for ok in [
        "https://example.com/latest.json",
        "http://localhost:8000/latest.json",
        "http://127.0.0.1:1/latest.json",
    ] {
        assert!(endpoint_url(ok).is_ok(), "{ok}");
    }
    for refused in [
        "http://example.com/latest.json",
        "file:///latest.json",
        "http://localhost.example.com/",
    ] {
        assert!(endpoint_url(refused).is_err(), "{refused}");
    }
}

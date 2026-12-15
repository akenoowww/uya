//! Keep approval, cancellation and recovery off the WebView fetch queue.
//! Only the running sidecar's loopback address and its current session are valid.
use crate::sidecar::{Connection, Sidecar};
use reqwest::{redirect::Policy, Client};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tauri::State;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BasicDecision {
    AllowOnce,
    AllowSearch,
    AllowSession,
    Reject,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RememberedChoice {
    AllowAlways,
    RejectAlways,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(crate) enum Decision {
    Basic(BasicDecision),
    Remembered {
        kind: RememberedChoice,
        #[serde(rename = "optionId")]
        option_id: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "method",
    content = "params",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Control {
    #[serde(rename = "runs.respondApproval")]
    Respond {
        run_id: String,
        request_id: String,
        decision: Decision,
    },
    #[serde(rename = "runs.respondInput")]
    Answer {
        run_id: String,
        request_id: String,
        answers: Option<Vec<Vec<String>>>,
    },
    #[serde(rename = "runs.steer")]
    Steer {
        run_id: String,
        text: String,
        #[serde(default)]
        restart: bool,
    },
    #[serde(rename = "runs.cancel")]
    Cancel { id: String },
    #[serde(rename = "runs.get")]
    Snapshot { id: String },
}

fn transport_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "Ядро не ответило вовремя. Проверьте состояние задачи.".into()
    } else {
        "Не удалось связаться с локальным ядром Uya.".into()
    }
}

fn encode(request: Control) -> Result<String, String> {
    // Eight questions with up to twelve 4096-character replies may include
    // escaped Unicode. Keep the much smaller control-message cap otherwise.
    let limit = if matches!(request, Control::Answer { .. }) {
        3 * 1024 * 1024
    } else if matches!(request, Control::Steer { .. }) {
        64 * 1024
    } else {
        4096
    };
    let mut payload = json!(request);
    payload["jsonrpc"] = json!("2.0");
    payload["id"] = json!(1);
    let bytes = payload.to_string();
    if bytes.len() > limit {
        return Err("Запрос управления слишком велик.".into());
    }
    Ok(bytes)
}

async fn send(connection: Connection, request: Control) -> Result<Value, String> {
    let bytes = encode(request)?;
    // The updater enables reqwest's rustls-no-provider feature, even for
    // loopback HTTP. It may not have initialized its provider yet.
    #[cfg(any(target_os = "macos", windows))]
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = Client::builder()
        .no_proxy()
        .http1_only()
        .redirect(Policy::none())
        .pool_max_idle_per_host(0)
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(transport_error)?;
    let data = client
        .post(format!("http://127.0.0.1:{}/rpc", connection.port))
        .bearer_auth(connection.token)
        .header("Content-Type", "application/json")
        .body(bytes)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(transport_error)?
        .bytes()
        .await
        .map_err(transport_error)?;
    serde_json::from_slice(&data).map_err(|_| "Не удалось прочитать ответ ядра Uya.".into())
}

#[tauri::command]
pub(crate) async fn run_control(
    sidecar: State<'_, Arc<Sidecar>>,
    request: Control,
) -> Result<Value, String> {
    let connection = sidecar.control_connection()?;
    send(connection, request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn steering_is_bound_to_a_run_and_restart_is_explicit() {
        let request: Control = serde_json::from_value(json!({"method":"runs.steer",
            "params":{"runId":"r","text":"Уточнение"}})).unwrap();
        let body: Value = serde_json::from_str(&encode(request).unwrap()).unwrap();
        assert_eq!(body["params"]["restart"], false);
        assert_eq!(body["params"]["runId"], "r");
        assert!(serde_json::from_value::<Control>(json!({"method":"runs.steer",
            "params":{"text":"no target"}})).is_err());
    }

    #[test]
    fn only_run_controls_are_allowed() {
        for value in [
            json!({"method":"runs.start","params":{"id":"abc"}}),
            json!({"method":"runs.cancel","params":{"id":"abc","url":"https://example.invalid"}}),
            json!({"method":"runs.respondApproval","params":{"runId":"a","requestId":"b","decision":"always"}}),
            json!({"method":"runs.respondApproval","params":{"runId":"a","requestId":"b","decision":"allow_always"}}),
            json!({"method":"runs.respondApproval","params":{"runId":"a","requestId":"b","decision":{"kind":"allow_always"}}}),
            json!({"method":"runs.respondApproval","params":{"runId":"a","requestId":"b","decision":{"kind":"allow_once","optionId":"other"}}}),
        ] {
            assert!(serde_json::from_value::<Control>(value).is_err());
        }
    }

    #[test]
    fn decisions_preserve_option_ids_and_questions_support_long_unicode_replies() {
        for kind in ["allow_always", "reject_always"] {
            let decision = json!({"kind":kind,"optionId":"option-project-only"});
            let request: Control = serde_json::from_value(json!({"method":"runs.respondApproval",
                "params":{"runId":"a","requestId":"b","decision":decision}}))
            .unwrap();
            let result: Value = serde_json::from_str(&encode(request).unwrap()).unwrap();
            assert_eq!(result["params"]["decision"], decision);
        }
        let reply = "я".repeat(4096);
        let request = Control::Answer {
            run_id: "one".into(),
            request_id: "two".into(),
            answers: Some(vec![vec![reply.clone()]]),
        };
        let result: Value = serde_json::from_str(&encode(request).unwrap()).unwrap();
        assert_eq!(result["params"]["answers"][0][0], reply);
        assert!(encode(Control::Cancel { id: reply }).is_err());
    }

    #[test]
    fn decisions_reach_the_local_sidecar_once_with_the_expected_scope() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(client.try_clone().unwrap());
            let mut lines = Vec::new();
            loop {
                let mut line = String::new();
                assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                if line.trim().is_empty() {
                    break;
                }
                lines.push(line.trim().to_ascii_lowercase());
            }
            assert_eq!(lines[0], "post /rpc http/1.1");
            assert!(lines.iter().any(|s| s == "authorization: bearer test-only"));
            let size = lines
                .iter()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let mut data = vec![0; size];
            reader.read_exact(&mut data).unwrap();
            let request = serde_json::from_slice::<Value>(&data).unwrap();
            assert_eq!(
                request,
                json!({"id":1,"jsonrpc":"2.0","method":"runs.respondApproval","params":{"runId":"r","requestId":"a","decision":"allow_once"}})
            );
            let response = r#"{"jsonrpc":"2.0","id":1,"result":null}"#;
            write!(client,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
        });
        let request = serde_json::from_value::<Control>(json!({"method":"runs.respondApproval","params":{"runId":"r","requestId":"a","decision":"allow_once"}})).unwrap();
        let answer = tauri::async_runtime::block_on(send(
            Connection {
                port,
                token: "test-only".into(),
            },
            request,
        ))
        .unwrap();
        assert_eq!(answer["id"], 1);
        server.join().unwrap();
    }
}

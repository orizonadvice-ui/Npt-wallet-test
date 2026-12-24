//! What only Android can do for the wallet: a secret behind the fingerprint,
//! and Tor. The Kotlin side is `android-src/org/abysswallet/device`. Elsewhere
//! every command says that it is not available.

use serde::{Deserialize, Serialize};
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Runtime};
use vault_bridge::BridgeError;

type Result<T> = std::result::Result<T, BridgeError>;

#[derive(Serialize, Deserialize)]
pub struct Tor {
    supported: bool,
    on: bool,
}

/// A secret (base64), and the form of it that is safe to store.
#[derive(Serialize, Deserialize)]
pub struct Sealed {
    secret: String,
    sealed: String,
}

#[derive(Deserialize)]
struct Available {
    available: bool,
}

#[derive(Deserialize)]
struct Opened {
    secret: String,
}

/// An answer without content.
#[derive(Deserialize)]
struct Nothing {}

#[cfg(target_os = "android")]
struct Device<R: Runtime>(tauri::plugin::PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("device")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                let handle =
                    _api.register_android_plugin("org.abysswallet.device", "DevicePlugin")?;
                _app.manage(Device(handle));
            }
            Ok(())
        })
        .build()
}

fn error(message: impl Into<String>) -> BridgeError {
    BridgeError {
        name: "Error".to_string(),
        message: message.into(),
    }
}

#[cfg(target_os = "android")]
async fn ask<T: serde::de::DeserializeOwned + Send + 'static>(
    app: AppHandle,
    command: &'static str,
    payload: serde_json::Value,
) -> Result<T> {
    use tauri::Manager;
    // A blocking thread: the answer may wait for a finger.
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Device<tauri::Wry>>()
            .0
            .run_mobile_plugin::<T>(command, payload)
            .map_err(|e| error(e.to_string()))
    })
    .await
    .map_err(|e| error(e.to_string()))?
}

#[cfg(not(target_os = "android"))]
async fn ask<T: serde::de::DeserializeOwned + Send + 'static>(
    _app: AppHandle,
    _command: &'static str,
    _payload: serde_json::Value,
) -> Result<T> {
    Err(error("Not available on this device."))
}

#[tauri::command]
pub async fn device_biometric_available(app: AppHandle) -> Result<bool> {
    let answer: Available = ask(app, "biometricAvailable", serde_json::json!({})).await?;
    Ok(answer.available)
}

#[tauri::command]
pub async fn device_biometric_seal(app: AppHandle, id: String) -> Result<Sealed> {
    ask(app, "biometricSeal", serde_json::json!({ "id": id })).await
}

#[tauri::command]
pub async fn device_biometric_open(app: AppHandle, id: String, sealed: String) -> Result<String> {
    let payload = serde_json::json!({ "id": id, "sealed": sealed });
    let answer: Opened = ask(app, "biometricOpen", payload).await?;
    Ok(answer.secret)
}

#[tauri::command]
pub async fn device_biometric_forget(app: AppHandle, id: String) -> Result<()> {
    let _: Option<Nothing> = ask(app, "biometricForget", serde_json::json!({ "id": id })).await?;
    Ok(())
}

/// Copies a secret, marked as one, and clears it from the clipboard after a minute.
#[tauri::command]
pub async fn device_copy_secret(app: AppHandle, text: String) -> Result<()> {
    let _: Option<Nothing> = ask(app, "copySecret", serde_json::json!({ "text": text })).await?;
    Ok(())
}

/// Puts the saved Tor choice in force; answers once it is.
#[tauri::command]
pub async fn device_tor_apply(app: AppHandle) -> Result<Tor> {
    ask(app, "torApply", serde_json::json!({})).await
}

#[tauri::command]
pub async fn device_tor_set(app: AppHandle, on: bool) -> Result<Tor> {
    ask(app, "torSet", serde_json::json!({ "on": on })).await
}

/// Whether the phone looks for payments while the app is closed, and may say so.
#[derive(Serialize, Deserialize)]
pub struct Watch {
    on: bool,
    allowed: bool,
}

#[tauri::command]
pub async fn device_watch_state(app: AppHandle) -> Result<Watch> {
    ask(app, "watchState", serde_json::json!({})).await
}

#[tauri::command]
pub async fn device_watch_allow(app: AppHandle) -> Result<Watch> {
    ask(app, "watchAllow", serde_json::json!({})).await
}

/// `marks`: the public marks of the wallet's addresses, 32 hex digits each.
#[tauri::command]
pub async fn device_watch_keep(app: AppHandle, node: String, marks: Vec<String>, height: u64) -> Result<Watch> {
    ask(app, "watchKeep", serde_json::json!({ "node": node, "marks": marks, "height": height })).await
}

#[tauri::command]
pub async fn device_watch_forget(app: AppHandle) -> Result<Watch> {
    ask(app, "watchForget", serde_json::json!({})).await
}

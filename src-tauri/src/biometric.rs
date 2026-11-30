//! Biometric unlock: forwards the frontend's calls to the native plugin that
//! keeps a biometric-protected key in the platform keystore. The scheme lives
//! in `src/lib/biometric.ts`; Android only for now (`BiometricPlugin.kt`), so
//! every other platform reports it as unavailable.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Runtime,
};

/// The native plugin's methods; nothing else can be called through it.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Method {
    Status,
    Seal,
    Open,
    Forget,
}

/// A rejection the frontend acts on by `code` (see `BiometricPlugin.kt`).
#[derive(Serialize)]
pub struct Failure {
    code: String,
    message: String,
}

#[cfg(target_os = "android")]
struct Native<R: Runtime>(tauri::plugin::PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("biometric")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                let handle = _api.register_android_plugin("com.icarus.diary", "BiometricPlugin")?;
                _app.manage(Native(handle));
            }
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn biometric<R: Runtime>(
    app: AppHandle<R>,
    method: Method,
    payload: Value,
) -> Result<Value, Failure> {
    #[cfg(target_os = "android")]
    {
        use tauri::{plugin::mobile::PluginInvokeError, Manager};
        let name = match method {
            Method::Status => "status",
            Method::Seal => "seal",
            Method::Open => "open",
            Method::Forget => "forget",
        };
        let native = app.state::<Native<R>>();
        native
            .0
            .run_mobile_plugin_async::<Value>(name, payload)
            .await
            .map_err(|error| match error {
                PluginInvokeError::InvokeRejected(response) => Failure {
                    code: response.code.unwrap_or_else(|| "failed".into()),
                    message: response.message.unwrap_or_default(),
                },
                other => Failure {
                    code: "failed".into(),
                    message: other.to_string(),
                },
            })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, method, payload);
        Err(Failure {
            code: "unavailable".into(),
            message: "Biometric unlock is not available on this platform".into(),
        })
    }
}

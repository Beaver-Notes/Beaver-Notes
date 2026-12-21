use serde_json::Value;
use tauri::AppHandle;
#[cfg(desktop)]
use tauri::Manager;

#[cfg(desktop)]
use crate::shared::MAIN_WINDOW_LABEL;
use crate::shared::{get_settings_value, AppState};

const MENU_HIDDEN_SETTING: &str = "visibilityMenubar";
const ZOOM_LEVEL_SETTING: &str = "zoomLevel";
const ZOOM_MIN: f64 = 0.5;
const ZOOM_MAX: f64 = 3.0;
const ZOOM_DEFAULT: f64 = 1.0;

/// Stored UI preferences native needs before the renderer can load them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct StoredUiSettings {
    pub(crate) menu_hidden: bool,
    pub(crate) zoom_level: f64,
}

impl StoredUiSettings {
    fn from_lookup(mut lookup: impl FnMut(&str) -> Option<Value>) -> Self {
        let menu_hidden = parse_menu_hidden(lookup(MENU_HIDDEN_SETTING).as_ref());
        let zoom_level = parse_zoom_level(lookup(ZOOM_LEVEL_SETTING).as_ref());
        Self {
            menu_hidden,
            zoom_level,
        }
    }
}

/// Where native UI preferences land. Production drives the main window; tests
/// record the calls without touching a webview.
pub(crate) trait UiSettingsEffects {
    fn set_menu_hidden(&mut self, hidden: bool);
    fn set_zoom(&mut self, level: f64);
}

/// `visibilityMenubar`: true or `"true"` means hidden; anything else is visible.
pub(crate) fn parse_menu_hidden(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(hidden)) => *hidden,
        Some(Value::String(raw)) => raw.trim() == "true",
        _ => false,
    }
}

/// `zoomLevel`: legacy `"1.20"` strings and numbers clamp to 0.5..=3.0; invalid
/// or missing values use 1.0.
pub(crate) fn parse_zoom_level(value: Option<&Value>) -> f64 {
    let parsed = match value {
        Some(Value::Number(number)) => number.as_f64(),
        Some(Value::String(raw)) if !raw.trim().is_empty() => raw.trim().parse::<f64>().ok(),
        _ => None,
    };
    match parsed {
        Some(level) if level.is_finite() => level.clamp(ZOOM_MIN, ZOOM_MAX),
        _ => ZOOM_DEFAULT,
    }
}

/// Applies UI preferences already read from storage through the injected effects.
pub(crate) fn apply_ui_settings_with(
    lookup: impl FnMut(&str) -> Option<Value>,
    effects: &mut impl UiSettingsEffects,
) {
    let settings = StoredUiSettings::from_lookup(lookup);
    effects.set_menu_hidden(settings.menu_hidden);
    effects.set_zoom(settings.zoom_level);
}

struct NativeUiEffects<'a> {
    app: &'a AppHandle,
    state: &'a AppState,
}

impl UiSettingsEffects for NativeUiEffects<'_> {
    fn set_menu_hidden(&mut self, hidden: bool) {
        #[cfg(desktop)]
        {
            if let Some(window) = self.app.get_webview_window(MAIN_WINDOW_LABEL) {
                let result = if hidden {
                    window.hide_menu()
                } else {
                    window.show_menu()
                };
                if let Err(err) = result {
                    crate::rs_log!("[settings] failed to apply menu visibility: {err}");
                }
            }
        }
        #[cfg(not(desktop))]
        {
            // Mobile has no native app menu to hide.
            let _ = (self.app, hidden);
        }
    }

    fn set_zoom(&mut self, level: f64) {
        #[cfg(desktop)]
        {
            if let Some(window) = self.app.get_webview_window(MAIN_WINDOW_LABEL) {
                if let Err(err) = window.set_zoom(level) {
                    crate::rs_log!("[settings] failed to apply stored zoom {level}: {err}");
                    return;
                }
            }
            match self.state.ui.zoom_level.lock() {
                Ok(mut current) => *current = level,
                Err(err) => crate::rs_log!("[settings] failed to record zoom level: {err}"),
            }
        }
        #[cfg(not(desktop))]
        {
            // Phones use the renderer CSS zoom fallback; never both mechanisms.
            let _ = (self.state, level);
        }
    }
}

/// Re-applies stored `visibilityMenubar` and `zoomLevel` to the native window.
///
/// Reads the active workspace's settings DB uncached, so boot, menu rebuilds and
/// workspace swaps see the rows that are current after the swap.
pub(crate) fn apply_stored_ui_settings(app: &AppHandle, state: &AppState) {
    let mut effects = NativeUiEffects { app, state };
    apply_ui_settings_with(|key| get_settings_value(app, state, key), &mut effects);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::collections::HashMap;

    #[derive(Debug, PartialEq)]
    enum RecordedEffect {
        MenuHidden(bool),
        Zoom(f64),
    }

    /// Stands in for the native window so tests never touch a real webview.
    #[derive(Default)]
    struct FakeEffects {
        effect_log: Vec<RecordedEffect>,
        menu_hidden: bool,
        zoom: f64,
    }

    impl UiSettingsEffects for FakeEffects {
        fn set_menu_hidden(&mut self, hidden: bool) {
            self.menu_hidden = hidden;
            self.effect_log.push(RecordedEffect::MenuHidden(hidden));
        }

        fn set_zoom(&mut self, level: f64) {
            self.zoom = level;
            self.effect_log.push(RecordedEffect::Zoom(level));
        }
    }

    fn stored(entries: &[(&str, Value)]) -> HashMap<String, Value> {
        entries
            .iter()
            .map(|(key, value)| ((*key).to_string(), value.clone()))
            .collect()
    }

    #[test]
    fn parses_menu_hidden_bool_and_legacy_true_string() {
        assert!(parse_menu_hidden(Some(&json!(true))));
        assert!(parse_menu_hidden(Some(&json!("true"))));
        assert!(parse_menu_hidden(Some(&json!(" true "))));
        assert!(!parse_menu_hidden(Some(&json!(false))));
        assert!(!parse_menu_hidden(Some(&json!("false"))));
        assert!(!parse_menu_hidden(Some(&json!(1))));
        assert!(!parse_menu_hidden(Some(&json!("1"))));
        assert!(!parse_menu_hidden(Some(&json!("yes"))));
        assert!(!parse_menu_hidden(Some(&json!(null))));
        assert!(!parse_menu_hidden(None));
    }

    #[test]
    fn parses_zoom_numeric_string_and_number_values() {
        assert_eq!(parse_zoom_level(Some(&json!("1.20"))), 1.2);
        assert_eq!(parse_zoom_level(Some(&json!(" 0.9 "))), 0.9);
        assert_eq!(parse_zoom_level(Some(&json!("2"))), 2.0);
        assert_eq!(parse_zoom_level(Some(&json!(1))), 1.0);
        assert_eq!(parse_zoom_level(Some(&json!(2.5))), 2.5);
        assert_eq!(parse_zoom_level(Some(&json!(0.5))), 0.5);
        assert_eq!(parse_zoom_level(Some(&json!(3.0))), 3.0);
    }

    #[test]
    fn invalid_zoom_defaults_to_one_and_out_of_range_clamps() {
        for invalid in [
            json!(null),
            json!(""),
            json!("   "),
            json!("NaN"),
            json!("Infinity"),
            json!("-Infinity"),
            json!("garbage"),
            json!(true),
            json!({}),
        ] {
            assert_eq!(
                parse_zoom_level(Some(&invalid)),
                1.0,
                "expected default for {invalid}"
            );
        }
        assert_eq!(parse_zoom_level(None), 1.0);

        assert_eq!(parse_zoom_level(Some(&json!(9))), 3.0);
        assert_eq!(parse_zoom_level(Some(&json!("9"))), 3.0);
        assert_eq!(parse_zoom_level(Some(&json!(3.1))), 3.0);
        assert_eq!(parse_zoom_level(Some(&json!(0.4))), 0.5);
        assert_eq!(parse_zoom_level(Some(&json!("0.4"))), 0.5);
        assert_eq!(parse_zoom_level(Some(&json!(-2))), 0.5);
        assert_eq!(parse_zoom_level(Some(&json!(0))), 0.5);
        assert_eq!(parse_zoom_level(Some(&json!("-2"))), 0.5);
    }

    #[test]
    fn helper_applies_menu_hidden_and_zoom_from_stored_values() {
        let values = stored(&[
            ("visibilityMenubar", json!(true)),
            ("zoomLevel", json!("1.20")),
        ]);
        let mut effects = FakeEffects {
            zoom: 1.0,
            ..Default::default()
        };

        apply_ui_settings_with(|key| values.get(key).cloned(), &mut effects);

        assert!(effects.menu_hidden);
        assert_eq!(effects.zoom, 1.2);
        assert_eq!(
            effects.effect_log,
            vec![RecordedEffect::MenuHidden(true), RecordedEffect::Zoom(1.2)]
        );
    }

    #[test]
    fn helper_defaults_to_visible_menu_and_normal_zoom_when_missing() {
        let values = stored(&[]);
        let mut effects = FakeEffects {
            menu_hidden: true,
            zoom: 1.5,
            ..Default::default()
        };

        apply_ui_settings_with(|key| values.get(key).cloned(), &mut effects);

        assert!(!effects.menu_hidden);
        assert_eq!(effects.zoom, 1.0);
    }

    #[test]
    fn workspace_activation_reapplies_values_from_the_new_workspace_store() {
        let workspace_a = stored(&[
            ("visibilityMenubar", json!(false)),
            ("zoomLevel", json!("1.00")),
        ]);
        let workspace_b = stored(&[
            ("visibilityMenubar", json!("true")),
            ("zoomLevel", json!("1.50")),
        ]);
        let stores = [&workspace_a, &workspace_b];
        let mut active_store = 0usize;
        let mut effects = FakeEffects {
            zoom: 1.0,
            ..Default::default()
        };

        apply_ui_settings_with(|key| stores[active_store].get(key).cloned(), &mut effects);
        assert!(!effects.menu_hidden);
        assert_eq!(effects.zoom, 1.0);

        // Activation swaps the settings pool to workspace B; the same helper
        // must read the arriving workspace's values, not keep workspace A's.
        active_store = 1;
        effects.effect_log.clear();
        apply_ui_settings_with(|key| stores[active_store].get(key).cloned(), &mut effects);

        assert!(effects.menu_hidden);
        assert_eq!(effects.zoom, 1.5);
        assert_eq!(
            effects.effect_log,
            vec![RecordedEffect::MenuHidden(true), RecordedEffect::Zoom(1.5)]
        );
    }

    #[cfg(desktop)]
    #[test]
    fn menu_rebuild_reapplies_stored_hidden_state_after_set_menu_reshows_it() {
        // `set_menu()` re-shows the native menu: start from that visible state.
        let values = stored(&[
            ("visibilityMenubar", json!(true)),
            ("zoomLevel", json!("1.20")),
        ]);
        let mut effects = FakeEffects {
            menu_hidden: false,
            zoom: 1.0,
            ..Default::default()
        };

        apply_ui_settings_with(|key| values.get(key).cloned(), &mut effects);

        assert!(
            effects.menu_hidden,
            "stored visibilityMenubar=true must hide the menu again after rebuild"
        );
        assert_eq!(effects.zoom, 1.2);
    }

    #[cfg(desktop)]
    #[test]
    fn reset_zoom_menu_arm_emits_reset_event() {
        let mut emitted = Vec::new();

        crate::menu::dispatch_zoom_menu_event("reset-zoom", |event| emitted.push(event));

        assert_eq!(emitted, vec!["menu-zoom-reset"]);
    }

    #[cfg(desktop)]
    #[test]
    fn zoom_in_and_out_menu_arms_keep_emitting_their_events() {
        let mut emitted = Vec::new();

        crate::menu::dispatch_zoom_menu_event("zoom-in", |event| emitted.push(event));
        crate::menu::dispatch_zoom_menu_event("zoom-out", |event| emitted.push(event));
        crate::menu::dispatch_zoom_menu_event("docs", |event| emitted.push(event));

        assert_eq!(emitted, vec!["menu-zoom-in", "menu-zoom-out"]);
    }

    #[test]
    fn keyring_warning_state_marks_reports_and_clears_the_failure() {
        let security = crate::shared::SecurityState::new();

        assert_eq!(
            security
                .vault_key_persist_failed_at()
                .expect("read initial"),
            0
        );

        let marked = security
            .mark_vault_key_persist_failed()
            .expect("mark failed");
        assert!(marked > 0);
        assert_eq!(
            security.vault_key_persist_failed_at().expect("read marked"),
            marked
        );

        security
            .clear_vault_key_persist_failed()
            .expect("clear failed");
        assert_eq!(
            security
                .vault_key_persist_failed_at()
                .expect("read cleared"),
            0
        );
    }

    #[test]
    fn keyring_warning_state_is_in_memory_only_per_security_state() {
        let first = crate::shared::SecurityState::new();
        let second = crate::shared::SecurityState::new();

        let marked = first.mark_vault_key_persist_failed().expect("mark failed");

        assert_eq!(
            second.vault_key_persist_failed_at().expect("read second"),
            0,
            "another instance must not see this device's transient warning"
        );
        assert_eq!(
            first.vault_key_persist_failed_at().expect("read first"),
            marked
        );
    }
}

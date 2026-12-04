use rune::{El, ScrollSpec, TextEdit, Tx, col, row, text};
use rune_kit::{ButtonVariant, Combobox, ComboboxOption, Placement, TextInput};

use super::chat::button;
use super::theme::{GUTTER, READING_WIDTH, STACK_GAP, Theme};
use super::{App, framed, page_header, quiet_error};
use crate::protocol::{SettingKey, Settings};

const PICKER_WIDTH: f32 = 360.0;
const LABEL_WIDTH: f32 = 120.0;

fn model_picker(s: &App, key: &str, settings: &Settings, t: &Theme, layer: &mut Vec<El>) -> El {
    let options: Vec<ComboboxOption> = if s.model_picker.is_open() {
        settings
            .models
            .iter()
            .map(|m| ComboboxOption { detail: m.id.clone(), ..ComboboxOption::new(m.id.as_str(), m.name.as_str()) })
            .collect()
    } else {
        settings.models.iter().filter(|m| m.id == settings.model).map(|m| ComboboxOption::new(m.id.as_str(), m.name.as_str())).collect()
    };
    Combobox::new(key, &s.model_picker, &options, |s: &mut App| &mut s.model_picker)
        .label("Model")
        .current(Some(settings.model.as_str()).filter(|m| !m.is_empty()))
        .placeholder("Pick a model")
        .search_placeholder("Search models…")
        .empty_message("No model matches.")
        .width(PICKER_WIDTH)
        .placement(Placement::BottomStart)
        .on_choose(|s: &mut App, id: &str, tx: &mut Tx| s.choose_model(id, tx))
        .build(&t.k, layer)
}

fn section(key: &str, title: &str, line: &str, control: El, error: Option<&str>, t: &Theme) -> El {
    framed(col(), t)
        .key(key.to_string())
        .role("group")
        .label(title.to_string())
        .gap(STACK_GAP)
        .child(
            col()
                .w_full()
                .gap(2.0)
                .child(text(title.to_string()).font(t.title).color(t.text))
                .child(text(line.to_string()).font(t.small).color(t.muted).wrap().w_full()),
        )
        .child(control)
        .children(error.map(|e| quiet_error(&format!("{key}/error"), e, t)))
}

fn folder_field(s: &App, key: SettingKey, access: fn(&mut App) -> &mut TextEdit, label: &str, placeholder: String, t: &Theme) -> El {
    let (edit, name) = if key == SettingKey::Memory { (&s.memory, "memory") } else { (&s.workspace, "workspace") };
    let field = TextInput::new(edit)
        .label(label)
        .placeholder(placeholder)
        .width(None)
        .invalid(s.setting_error(key).is_some())
        .on_edit(access)
        .on_submit(move |s: &mut App, _: &mut Tx| s.save_setting(key))
        .build(&t.k)
        .key(format!("settings/{name}"))
        .grow(1.0)
        .shrink()
        .min_w(0.0);
    let save = button("Save", ButtonVariant::Neutral).on_press(move |s: &mut App| s.save_setting(key)).build(&t.k).key(format!("settings/{name}/save"));
    let choose = (key == SettingKey::Workspace)
        .then(|| button("Choose…", ButtonVariant::Ghost).on_press_tx(|s: &mut App, tx: &mut Tx| s.choose_workspace(tx)).build(&t.k).key("settings/workspace/choose"));
    row().w_full().gap(STACK_GAP).center_y().child(field).child(save).children(choose)
}

fn fact(key: &str, label: &str, value: String, t: &Theme) -> El {
    row()
        .key(key.to_string())
        .role("text")
        .label(format!("{label}: {value}"))
        .w_full()
        .gap(12.0)
        .child(text(label.to_string()).font(t.small).color(t.muted).w(LABEL_WIDTH).a11y_hidden())
        .child(text(value).font(t.small).color(t.text).wrap().grow(1.0).shrink().min_w(0.0).selectable(true).a11y_hidden())
}

pub fn view(s: &App, t: &Theme, layer: &mut Vec<El>) -> El {
    let settings = s.model.settings.clone().unwrap_or_default();
    let workspace = section(
        "settings/workspace-group",
        "Workspace folder",
        "Bots, skills and routines live in its .agents folder.",
        folder_field(s, SettingKey::Workspace, |s| &mut s.workspace, "Workspace folder", "Folder path".into(), t),
        s.setting_error(SettingKey::Workspace),
        t,
    );
    let model = section(
        "settings/model-group",
        "Model",
        "Every bot uses it unless its file names another.",
        row().w_full().child(model_picker(s, "settings/model", &settings, t, layer)),
        s.setting_error(SettingKey::Model),
        t,
    );
    let memory = section(
        "settings/memory-group",
        "Memory folder",
        "Where bots keep what they learn. Leave it empty for the default.",
        folder_field(s, SettingKey::Memory, |s| &mut s.memory, "Memory folder", format!("{}/memory", settings.workspace), t),
        s.setting_error(SettingKey::Memory),
        t,
    );
    let about = framed(col(), t)
        .key("settings/about")
        .gap(6.0)
        .child(fact("settings/state", "State folder", settings.state_dir.clone(), t))
        .child(fact("settings/bots", "Bots loaded", s.model.bots.len().to_string(), t));
    col()
        .key("settings")
        .role("region")
        .label("Settings")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .on_escape(|s: &mut App, _: &mut Tx| s.close_settings())
        .child(
            col()
                .w_full()
                .max_w(READING_WIDTH)
                .self_center()
                .px(GUTTER)
                .pt(40.0)
                .pb(GUTTER)
                .gap(20.0)
                .child(page_header(
                    "Settings",
                    "Where Hato finds its bots and which model they use.",
                    button("Back", ButtonVariant::Ghost).on_press(|s: &mut App| s.close_settings()).build(&t.k).key("settings/back"),
                    t,
                ))
                .child(col().w_full().gap(STACK_GAP).child(workspace).child(model).child(memory).child(about)),
        )
}

pub fn setup(s: &App, t: &Theme, layer: &mut Vec<El>) -> El {
    let settings = s.model.settings.clone().unwrap_or_default();
    let bots = s.model.bots.is_empty().then(|| {
        text(format!("Bots are Markdown files in {}/.agents/bots.", settings.workspace)).key("setup/bots").font(t.small).color(t.muted).wrap().w_full()
    });
    col()
        .key("setup")
        .role("region")
        .label("Set up")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .child(
            col()
                .w_full()
                .max_w(READING_WIDTH)
                .self_center()
                .px(GUTTER)
                .pt(40.0)
                .gap(12.0)
                .child(text("Pick a model to start.").role("heading").font(t.heading).color(t.text))
                .child(model_picker(s, "setup/model", &settings, t, layer))
                .children(s.setting_error(SettingKey::Model).map(|e| quiet_error("setup/model/error", e, t)))
                .children(bots),
        )
}

use rune::{El, ScrollSpec, Tx, col, row, text};
use rune_kit::{ButtonVariant, Combobox, ComboboxOption, Placement, TextInput};

use super::App;
use super::theme::{GUTTER, READING_WIDTH, STACK_GAP, Theme};
use crate::protocol::{SettingKey, Settings};

fn model_picker(s: &App, key: &str, settings: &Settings, t: &Theme, layer: &mut Vec<El>) -> El {
    let open = s.model_picker.is_open();
    let options: Vec<ComboboxOption> = settings
        .models
        .iter()
        .filter(|m| open || m.id == settings.model)
        .map(|m| ComboboxOption { detail: if open { m.id.clone() } else { String::new() }, ..ComboboxOption::new(m.id.as_str(), m.name.as_str()) })
        .collect();
    Combobox::new(key, &s.model_picker, &options, |s: &mut App| &mut s.model_picker)
        .label("Model")
        .current(Some(settings.model.as_str()).filter(|m| !m.is_empty()))
        .placeholder("Pick a model")
        .search_placeholder("Search models…")
        .empty_message("No model matches.")
        .width(360.0)
        .placement(Placement::BottomStart)
        .on_choose(|s: &mut App, id: &str, tx: &mut Tx| s.choose_model(id, tx))
        .build(&t.k, layer)
}

fn section(s: &App, key: SettingKey, name: &str, title: &str, line: &str, control: El, t: &Theme) -> El {
    t.framed(col())
        .key(name)
        .role("group")
        .label(title)
        .gap(STACK_GAP)
        .child(col().w_full().gap(2.0).child(text(title).font(t.title).color(t.text)).child(text(line).font(t.small).color(t.muted).wrap().w_full()))
        .child(control)
        .children(s.setting_error(key).map(|e| t.error(&format!("{name}/error"), e)))
}

fn folder_field(s: &App, key: SettingKey, label: &str, placeholder: String, t: &Theme) -> El {
    let (edit, name, access): (_, _, fn(&mut App) -> &mut rune::TextEdit) =
        if key == SettingKey::Memory { (&s.memory, "memory", |s| &mut s.memory) } else { (&s.workspace, "workspace", |s| &mut s.workspace) };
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
    let save = t.button("Save", ButtonVariant::Neutral, format!("settings/{name}/save"), move |s, _| s.save_setting(key));
    let choose = (key == SettingKey::Workspace).then(|| t.button("Choose…", ButtonVariant::Ghost, "settings/workspace/choose", |s, tx| s.choose_workspace(tx)));
    row().w_full().gap(STACK_GAP).center_y().child(field).child(save).children(choose)
}

fn fact(key: &str, label: &str, value: String, t: &Theme) -> El {
    row()
        .key(key)
        .role("text")
        .label(format!("{label}: {value}"))
        .w_full()
        .gap(12.0)
        .child(text(label).font(t.small).color(t.muted).w(120.0).a11y_hidden())
        .child(text(value).font(t.small).color(t.text).wrap().grow(1.0).shrink().min_w(0.0).selectable(true).a11y_hidden())
}

pub fn view(s: &App, t: &Theme, layer: &mut Vec<El>) -> El {
    let settings = s.model.settings.clone().unwrap_or_default();
    let workspace = folder_field(s, SettingKey::Workspace, "Workspace folder", "Folder path".into(), t);
    let model = row().w_full().child(model_picker(s, "settings/model", &settings, t, layer));
    let memory = folder_field(s, SettingKey::Memory, "Memory folder", format!("{}/memory", settings.workspace), t);
    let about = t
        .framed(col())
        .key("settings/about")
        .gap(6.0)
        .child(fact("settings/state", "State folder", settings.state_dir.clone(), t))
        .child(fact("settings/bots", "Bots loaded", s.model.bots.len().to_string(), t));
    let sections = col()
        .w_full()
        .gap(STACK_GAP)
        .child(section(s, SettingKey::Workspace, "settings/workspace-group", "Workspace folder", "Bots, skills and routines live in its .agents folder.", workspace, t))
        .child(section(s, SettingKey::Model, "settings/model-group", "Model", "Every bot uses it unless its file names another.", model, t))
        .child(section(s, SettingKey::Memory, "settings/memory-group", "Memory folder", "Where bots keep what they learn. Leave it empty for the default.", memory, t))
        .child(about);
    t.page("settings", "region", "Settings", "Where Hato finds its bots and which model they use.", "Back", [sections]).scroll(ScrollSpec::default())
}

pub fn setup(s: &App, t: &Theme, layer: &mut Vec<El>) -> El {
    let settings = s.model.settings.clone().unwrap_or_default();
    let bots = s.model.bots.is_empty().then(|| {
        text(format!("Bots are Markdown files in {}/.agents/bots.", settings.workspace)).key("setup/bots").font(t.small).color(t.muted).wrap().w_full()
    });
    col().key("setup").role("region").label("Set up").w_full().grow(1.0).min_h(0.0).child(
        col()
            .w_full()
            .max_w(READING_WIDTH)
            .self_center()
            .px(GUTTER)
            .pt(40.0)
            .gap(12.0)
            .child(text("Pick a model to start.").role("heading").font(t.heading).color(t.text))
            .child(model_picker(s, "setup/model", &settings, t, layer))
            .children(s.setting_error(SettingKey::Model).map(|e| t.error("setup/model/error", e)))
            .children(bots),
    )
}

use rune::{Color, El, TextStyle, Tx, col, row, text};
use rune_kit::{Button, ButtonMetrics, ButtonVariant, CheckboxColors, Kit, SegmentedMetrics};

use super::App;

pub const SIDEBAR_WIDTH: f32 = 260.0;
pub const READING_WIDTH: f32 = 720.0;
pub const MEASURE: f32 = 580.0;
pub const GUTTER: f32 = 24.0;
pub const BAR_HEIGHT: f32 = 52.0;
pub const CONTROL_HEIGHT: f32 = 28.0;
pub const FIELD_LINE_HEIGHT: f32 = 33.5;
pub const STACK_GAP: f32 = 8.0;
pub const SEGMENT_PADDING: f32 = 10.0;

pub struct Theme {
    pub k: Kit,
    pub body: TextStyle,
    pub name: TextStyle,
    pub meta: TextStyle,
    pub small: TextStyle,
    pub title: TextStyle,
    pub heading: TextStyle,
    pub page: Color,
    pub sidebar: Color,
    pub bubble: Color,
    pub card: Color,
    pub line: Color,
    pub edge: Color,
    pub focus_edge: Color,
    pub text: Color,
    pub muted: Color,
}

pub fn theme(dark: bool) -> Theme {
    let mut k = Kit::neutral(dark);
    let mut buttons = ButtonMetrics::kit(&k);
    buttons.regular = ButtonMetrics { height: CONTROL_HEIGHT, padding_x: 12.0, ..buttons.regular };
    k.metrics.button = Some(buttons);
    k.metrics.segmented = Some(SegmentedMetrics { height: CONTROL_HEIGHT, padding_x: SEGMENT_PADDING, ..SegmentedMetrics::kit(&k) });
    k.segments_fit_labels = true;
    k.metrics.checkbox = Some(CheckboxColors { fill: k.c.bg_contrast, border: k.c.bg_contrast, mark: k.c.text_contrast });
    if !dark {
        k.c.layer_04 = k.c.layer_03;
    }
    let c = k.c;
    Theme {
        body: k.ty.body.lh(23.0),
        name: k.ty.text_xsmall_medium.lh(16.0),
        meta: k.ty.caption(),
        small: k.ty.text_xsmall,
        title: k.ty.ui_medium,
        heading: TextStyle { size: 20.0, weight: 600.0, ..k.ty.body }.lh(28.0),
        page: c.bg_base,
        sidebar: c.page,
        bubble: c.layer_02,
        card: c.layer_01,
        line: c.border_muted,
        edge: c.border_base,
        focus_edge: c.text_muted.alpha(0.6),
        text: c.text_base,
        muted: c.text_muted,
        k,
    }
}

pub fn actions(buttons: impl IntoIterator<Item = El>) -> El {
    row().gap(STACK_GAP).center_y().children(buttons)
}

impl Theme {
    pub fn button(&self, label: &str, variant: ButtonVariant, key: impl Into<String>, f: impl Fn(&mut App, &mut Tx) + 'static) -> El {
        Button::new(label).variant(variant).on_press_tx(f).build(&self.k).key(key)
    }

    pub fn page(&self, key: &str, role: &'static str, title: &str, line: &str, close: &str, body: impl IntoIterator<Item = El>) -> El {
        let close = self.button(close, ButtonVariant::Ghost, format!("{key}/{}", close.to_lowercase()), |s, _| s.close());
        let header = row().w_full().center_y().gap(12.0).child(text(title).font(self.heading).color(self.text).grow(1.0).shrink()).child(close);
        col().key(key).role(role).label(title).w_full().grow(1.0).min_h(0.0).on_escape(|s: &mut App, _: &mut Tx| s.close()).child(
            col()
                .w_full()
                .max_w(READING_WIDTH)
                .self_center()
                .px(GUTTER)
                .pt(40.0)
                .pb(GUTTER)
                .gap(20.0)
                .child(col().w_full().gap(4.0).child(header).child(text(line).font(self.small).color(self.muted).wrap().w_full()))
                .children(body),
        )
    }

    pub fn empty_note(&self, key: &str, title: &str, line: &str) -> El {
        col()
            .key(key)
            .w_full()
            .padding(20.0)
            .gap(4.0)
            .radius(self.k.radius.lg)
            .border(1.0, self.line)
            .child(text(title).font(self.title).color(self.text))
            .child(text(line).font(self.small).color(self.muted).wrap().w_full())
    }

    pub fn framed(&self, e: El) -> El {
        e.w_full().px(14.0).py(12.0).radius(self.k.radius.lg).border(1.0, self.edge)
    }

    pub fn error(&self, key: &str, error: &str) -> El {
        text(error).key(key).role("alert").font(self.small).color(self.k.c.danger.fg).wrap().w_full()
    }

    pub fn panel(&self, edge: Color, bot: &str, doing: String) -> El {
        col()
            .w_full()
            .padding(14.0)
            .gap(10.0)
            .radius(self.k.radius.lg)
            .fill(self.card)
            .border(1.0, edge)
            .child(row().gap(6.0).child(text(bot).font(self.name).color(self.muted)).child(text(doing).font(self.name).color(self.text)))
    }
}

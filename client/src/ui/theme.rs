use rune::{Color, TextStyle};
use rune_kit::{ButtonMetrics, CheckboxColors, Kit, SegmentedMetrics};

pub const SIDEBAR_WIDTH: f32 = 260.0;
pub const READING_WIDTH: f32 = 720.0;
pub const MEASURE: f32 = 580.0;
pub const GUTTER: f32 = 24.0;
pub const BAR_HEIGHT: f32 = 52.0;
pub const CONTROL_HEIGHT: f32 = 28.0;
pub const FIELD_LINE_HEIGHT: f32 = 33.5;
pub const STACK_GAP: f32 = 8.0;
pub const CARD_PADDING: f32 = 14.0;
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

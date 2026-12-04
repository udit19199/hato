use rune::{Color, TextStyle};
use rune_kit::Kit;

pub const SIDEBAR_WIDTH: f32 = 260.0;
pub const READING_WIDTH: f32 = 720.0;

pub struct Theme {
    pub k: Kit,
    pub body: TextStyle,
    pub name: TextStyle,
    pub meta: TextStyle,
    pub title: TextStyle,
    pub heading: TextStyle,
    pub page: Color,
    pub sidebar: Color,
    pub bubble: Color,
    pub line: Color,
    pub text: Color,
    pub muted: Color,
    pub faint: Color,
}

pub fn theme(dark: bool) -> Theme {
    let k = Kit::neutral(dark);
    let c = &k.c;
    Theme {
        body: k.ty.body.lh(23.0),
        name: k.ty.small_medium.lh(16.0),
        meta: k.ty.caption(),
        title: k.ty.ui_medium,
        heading: TextStyle { size: 20.0, weight: 600.0, ..k.ty.body }.lh(28.0),
        page: c.bg_base,
        sidebar: c.page,
        bubble: c.layer_02,
        line: c.border_muted,
        text: c.text_base,
        muted: c.text_muted,
        faint: c.text_faint,
        k,
    }
}

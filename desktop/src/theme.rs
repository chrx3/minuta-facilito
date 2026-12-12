//! The web's design tokens (`src/styles/tokens.css`) for light and dark mode.

use rune::{Color, oklch, oklcha};
use rune_kit_core::{Kit, PaletteSeed};

#[derive(Clone, Copy)]
pub struct Tokens {
    pub bg: Color,
    pub surface: Color,
    pub surface_2: Color,
    pub surface_3: Color,
    pub border: Color,
    pub text: Color,
    pub muted: Color,
    pub accent: Color,
    pub accent_text: Color,
    pub accent_soft: Color,
    pub on_accent: Color,
    pub agent: Color,
    pub progress: Color,
    pub progress_soft: Color,
    pub danger: Color,
    pub danger_soft: Color,
    pub warn: Color,
    pub warn_soft: Color,
    pub rec: Color,
}

pub fn tokens(dark: bool) -> Tokens {
    if dark {
        Tokens {
            bg: oklch(0.175, 0.012, 215.0),
            surface: oklch(0.235, 0.014, 215.0),
            surface_2: oklch(0.205, 0.013, 215.0),
            surface_3: oklch(0.285, 0.016, 215.0),
            border: oklcha(1.0, 0.0, 0.0, 0.09),
            text: oklch(0.95, 0.005, 200.0),
            muted: oklch(0.73, 0.015, 210.0),
            accent: Color::srgb(0x0f7b6c),
            accent_text: oklch(0.8, 0.11, 183.0),
            accent_soft: oklch(0.3, 0.045, 190.0),
            on_accent: Color::srgb(0xffffff),
            agent: oklch(0.66, 0.17, 290.0),
            progress: oklch(0.74, 0.12, 255.0),
            progress_soft: oklch(0.29, 0.05, 255.0),
            danger: oklch(0.76, 0.14, 25.0),
            danger_soft: oklch(0.29, 0.06, 25.0),
            warn: oklch(0.82, 0.12, 80.0),
            warn_soft: oklch(0.3, 0.05, 70.0),
            rec: oklch(0.6, 0.22, 27.0),
        }
    } else {
        Tokens {
            bg: oklch(0.972, 0.004, 195.0),
            surface: oklch(1.0, 0.0, 0.0),
            surface_2: oklch(0.955, 0.006, 195.0),
            surface_3: oklch(0.925, 0.008, 195.0),
            border: oklch(0.905, 0.007, 195.0),
            text: oklch(0.245, 0.02, 215.0),
            muted: oklch(0.5, 0.02, 215.0),
            accent: Color::srgb(0x0f7b6c),
            accent_text: Color::srgb(0x0b6a5c),
            accent_soft: Color::srgb(0xe1f3ef),
            on_accent: Color::srgb(0xffffff),
            agent: oklch(0.52, 0.19, 290.0),
            progress: oklch(0.5, 0.16, 255.0),
            progress_soft: oklch(0.955, 0.03, 255.0),
            danger: oklch(0.5, 0.19, 27.0),
            danger_soft: oklch(0.965, 0.025, 25.0),
            warn: oklch(0.47, 0.12, 60.0),
            warn_soft: oklch(0.96, 0.05, 85.0),
            rec: oklch(0.6, 0.22, 27.0),
        }
    }
}

/// rune-kit components (buttons, switch, select) derived from the same palette.
pub fn kit(t: &Tokens) -> Kit {
    let mut k = Kit::from_palette(PaletteSeed { bg: t.surface, fg: t.text, accent: t.accent });
    k.c.border_focus = t.accent;
    k
}

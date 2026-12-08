//! Is a question card `preview` something to look at, or only words in a frame?
//! (Joe, 2026-12-08: "i so often get previews being just text... why is it even
//! a preview then".) The card draws every preview in a framed, clipped,
//! click-to-enlarge box, which is the wrong place for prose: the question, the
//! option description and the reply all render markdown.
//!
//! The rule leans towards accepting, so a real mockup is never refused. It was
//! calibrated on the 2575 distinct previews in this PC's transcripts.

use std::collections::HashSet;

use once_cell::sync::Lazy;
use regex::Regex;

/// Elements that draw something with no styling at all.
const DRAWN_TAGS: [&str; 12] = [
    "img", "svg", "video", "canvas", "picture", "iframe", "button", "input", "select", "textarea",
    "progress", "meter",
];

/// A border or a theme shade makes a table of words no less a table of words,
/// and markdown draws tables. Only a literal fill counts there (a swatch).
const TABLE_TAGS: [&str; 8] = ["table", "thead", "tbody", "tfoot", "tr", "th", "td", "col"];

/// The longest visible text that still reads as a specimen (a chip, a toast, a
/// header in a typeface) rather than prose someone wrapped in one box or class.
const SPECIMEN_CHARS: usize = 120;

/// Distinct class names from which the markup is a component, not a styled wrapper.
const COMPONENT_CLASSES: usize = 3;

static COMMENT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<!--.*?(?:-->|\z)").unwrap());
static STYLE_BLOCK: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?is)<style\b[^>]*>(.*?)(?:</style\s*>|\z)").unwrap());
static SCRIPT_BLOCK: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?is)<script\b[^>]*>.*?(?:</script\s*>|\z)").unwrap());
static CSS_RULE: Lazy<Regex> = Lazy::new(|| Regex::new(r"([^{}]*)\{([^{}]*)\}").unwrap());
static TAG: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"<(/?[a-zA-Z][a-zA-Z0-9-]*|!)((?:"[^"]*"|'[^']*'|[^>"'])*)>"#).unwrap()
});
static ATTR: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)(?:^|\s)(class|style)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#).unwrap()
});
static ENTITY: Lazy<Regex> = Lazy::new(|| Regex::new(r"&#?[a-zA-Z0-9]+;").unwrap());

/// True when a CSS declaration list paints or lays out a box.
fn draws_a_box(declarations: &str) -> bool {
    declarations
        .split(';')
        .filter_map(|d| d.split_once(':'))
        .any(|(property, value)| {
            let property = property.trim().to_ascii_lowercase();
            let value = value.trim().to_ascii_lowercase();
            if matches!(
                value.as_str(),
                "" | "0"
                    | "none"
                    | "transparent"
                    | "inherit"
                    | "initial"
                    | "unset"
                    | "auto"
                    | "100%"
                    | "static"
            ) {
                return false;
            }
            // The frame already sits on the theme's own surfaces, so painting one
            // again draws nothing to look at.
            if matches!(property.as_str(), "background" | "background-color")
                && [
                    "var(--color-background",
                    "var(--color-surface)",
                    "var(--color-surface,",
                ]
                .iter()
                .any(|p| value.starts_with(p))
            {
                return false;
            }
            match property.as_str() {
                "border-collapse" | "border-spacing" => false,
                "width" | "height" | "min-width" | "min-height" | "position" | "gap"
                | "transform" | "aspect-ratio" | "filter" | "float" | "columns" => true,
                "display" => {
                    value.starts_with("flex")
                        || value.starts_with("grid")
                        || value.starts_with("inline-")
                }
                p => [
                    "background",
                    "border",
                    "box-shadow",
                    "outline",
                    "grid",
                    "flex",
                ]
                .iter()
                .any(|k| p.starts_with(k)),
            }
        })
}

/// True when a `font` or `font-family` value names a typeface of its own, not the
/// generic stack any sentence gets.
fn names_a_typeface(value: &str) -> bool {
    let first = value.split(',').next().unwrap_or("").trim();
    let family = first.split_whitespace().next_back().unwrap_or("");
    !family.starts_with("var(")
        && ![
            "sans-serif",
            "serif",
            "monospace",
            "system-ui",
            "ui-monospace",
            "ui-sans-serif",
        ]
        .contains(&family)
}

/// True when a cell is filled with a literal colour, which markdown cannot draw.
fn paints_a_swatch(declarations: &str) -> bool {
    declarations
        .split(';')
        .filter_map(|d| d.split_once(':'))
        .any(|(property, value)| {
            let value = value.trim().to_ascii_lowercase();
            property
                .trim()
                .to_ascii_lowercase()
                .starts_with("background")
                && ["#", "rgb", "hsl", "linear-gradient"]
                    .iter()
                    .any(|p| value.starts_with(p))
        })
}

/// How the declarations style the words themselves: `look` is a typeface or any
/// colour but the theme's own text colours, which makes even a bare word a thing to look at; `tone` is any
/// colour, weight or size, which only means something when several elements of
/// one fragment differ (a designed card). Text colours and sizes alone are how a
/// chat dresses up a sentence.
fn text_styling(declarations: &str) -> (bool, bool) {
    let (mut look, mut tone) = (false, false);
    for (property, value) in declarations.split(';').filter_map(|d| d.split_once(':')) {
        let value = value.trim().to_ascii_lowercase();
        if value == "inherit" {
            continue;
        }
        match property.trim().to_ascii_lowercase().as_str() {
            "font" | "font-family" => (look, tone) = (look || names_a_typeface(&value), true),
            "letter-spacing" | "text-transform" => (look, tone) = (true, true),
            "color" => (look, tone) = (look || !value.starts_with("var(--color-text"), true),
            "font-size" | "font-weight" | "opacity" => tone = true,
            _ => {}
        }
    }
    (look, tone)
}

/// Whether a stylesheet selector only ever lands on table parts.
fn selects_only_table_parts(selector: &str) -> bool {
    selector.split(',').all(|one| {
        let last = one
            .split(|c: char| c.is_whitespace() || c == '>')
            .filter(|s| !s.is_empty())
            .next_back();
        last.is_some_and(|s| {
            TABLE_TAGS.contains(
                &s.split(':')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
            )
        })
    })
}

/// What a fragment's own CSS adds, counted per element (or stylesheet rule).
/// Of table parts only a literal fill is counted.
#[derive(Default)]
struct Styled {
    boxes: usize,
    toned: usize,
    look: bool,
}

impl Styled {
    fn add(&mut self, declarations: &str) {
        let (look, tone) = text_styling(declarations);
        self.boxes += usize::from(draws_a_box(declarations));
        self.toned += usize::from(tone);
        self.look |= look;
    }
}

/// True when the fragment would put nothing but words in the preview frame.
pub fn is_text_only(html: &str) -> bool {
    let html = COMMENT.replace_all(html, " ");
    let html = SCRIPT_BLOCK.replace_all(&html, " ");
    let mut styled = Styled::default();
    for block in STYLE_BLOCK.captures_iter(&html) {
        for rule in CSS_RULE.captures_iter(&block[1]) {
            if !selects_only_table_parts(&rule[1]) {
                styled.add(&rule[2]);
            }
        }
    }
    let body = STYLE_BLOCK.replace_all(&html, " ");
    let mut classes: HashSet<String> = HashSet::new();
    for tag in TAG.captures_iter(&body) {
        let name = tag[1].to_ascii_lowercase();
        if DRAWN_TAGS.contains(&name.as_str()) {
            return false;
        }
        for attr in ATTR.captures_iter(&tag[2]) {
            let value = attr
                .get(2)
                .or_else(|| attr.get(3))
                .or_else(|| attr.get(4))
                .map_or("", |m| m.as_str());
            if attr[1].eq_ignore_ascii_case("class") {
                classes.extend(value.split_whitespace().map(str::to_string));
            } else if !TABLE_TAGS.contains(&name.as_str()) {
                styled.add(value);
            } else if paints_a_swatch(value) {
                styled.boxes += 1;
            }
        }
    }
    let Styled { boxes, toned, look } = styled;
    // Boxes beside or inside boxes, a component's classes, or one box whose
    // parts are styled apart: a layout, however much it says.
    if boxes >= 2 || classes.len() >= COMPONENT_CLASSES || (boxes == 1 && toned >= 3) {
        return false;
    }
    let own_classes = classes
        .iter()
        .any(|c| c != "muted" && !c.starts_with("text-"));
    if boxes == 0 && !own_classes && !look && toned < 2 {
        return true;
    }
    let words = TAG.replace_all(&body, " ");
    let words = ENTITY.replace_all(&words, "x");
    let visible = words.split_whitespace().collect::<Vec<_>>().join(" ");
    visible.chars().count() > SPECIMEN_CHARS
}

#[cfg(test)]
mod tests {
    use super::is_text_only;

    const PROSE: &str = "The latest full release is out! All three platforms have been updated. App: the landing page, \
old links redirect after a slug change, and a clearer message when a debit card is rejected.";

    /// Shapes taken from real cards: each one is words and nothing to look at.
    #[test]
    fn words_in_a_frame_are_text_only() {
        let cases = [
            "Layout approved as shown.".to_string(),
            "<p>Accepted as is.</p>".to_string(),
            "<!-- hand-styled-ok --><p>Dropdown 1 on the board: third option.</p>".to_string(),
            "<div style=\"padding:12px;color:var(--color-text-muted)\">No change to the ring.</div>".to_string(),
            "<div style='padding:10px;font-size:12px'>Rows with inline decision buttons.</div>".to_string(),
            "<div style='padding:12px;font-family:sans-serif;color:var(--color-text)'>No change</div>".to_string(),
            "<div style='padding:8px;font:12px sans-serif'>Grey tags, no Hobbies</div>".to_string(),
            "<div style='padding:10px;background:var(--color-background);color:var(--color-text)'>Ship this look.</div>".to_string(),
            "<div class=\"muted\">Accepted as is.</div>".to_string(),
            "<p class=\"text-sm\">One footer component used by sheets and dialogs.</p>".to_string(),
            "<ul><li><b>Click</b> part: toolbar</li><li>Drag to move</li></ul>".to_string(),
            "<pre># CONTEXT\nTraffic Partner is a Partner with a type.</pre>".to_string(),
            "<table style='border-collapse:collapse;width:100%'><tr><th style='border:1px solid #333'>Site</th>\
<td style='border:1px solid #333'>247 React</td></tr></table>"
                .to_string(),
            "<style>td,th{border:1px solid var(--color-border)}</style><table><tr><td>Tool</td></tr></table>".to_string(),
            format!("<p>{PROSE}</p>"),
            // The card in Joe's screenshot: one skinned box around a release message.
            format!("<div style=\"background:var(--color-surface);color:var(--color-text);padding:16px\">{PROSE}<br><b>App</b></div>"),
            format!("<div class=\"cdash-card\"><div class=\"cdash-h\">Message box</div><p>{PROSE}</p></div>"),
            format!("<p class=\"text-sm\">{PROSE}</p>"),
            format!("<div style=\"font:13px system-ui\">{PROSE}</div>"),
            // A drafted message with spaced paragraphs is still one box of words.
            format!("<div style='background:var(--color-surface);color:var(--color-text)'><p style='margin:0 0 12px'>{PROSE}</p><p style='margin:0 0 12px'>{PROSE}</p></div>"),
            "<script>draw()</script><p>Nothing runs here.</p>".to_string(),
            "<p>Unfinished</p><!-- <img src='x.png'>".to_string(),
        ];
        for html in &cases {
            assert!(is_text_only(html), "should be text only: {html}");
        }
    }

    /// A refused mockup is worse than a framed sentence, so every kind of real
    /// visual the transcripts hold must pass.
    #[test]
    fn things_to_look_at_are_not_text_only() {
        let cases = [
            "<img src=\"file:///C:/shots/after.png\">".to_string(),
            format!("<p>{PROSE}</p><img src='file:///C:/x.png'>"),
            "<svg viewBox='0 0 10 10'><rect width='4' height='4'/></svg>".to_string(),
            format!("<div class=\"composer-field\"><textarea placeholder=\"{PROSE}\"></textarea></div>"),
            "<button class=\"next-chip\">Skip Trello for now</button>".to_string(),
            "<span class=\"sb-chip sb-git\"><span class=\"sb-git-seg\"><i class=\"ph ph-folder\"></i>zng-admin</span></span>".to_string(),
            format!("<div class=\"mc-card mc-k-plan\"><div class=\"mc-label\">Plan</div><div class=\"mc-body\">{PROSE}</div></div>"),
            "<div class=\"chat-row\">Wrap up</div>".to_string(),
            "<i class=\"ph ph-crown\"></i>".to_string(),
            "<div style=\"background: var(--color-surface); border: 1px solid #333\">Wrap up</div>".to_string(),
            "<div style='padding:10px'><span style='min-width:22px;height:22px;border:1px solid #444'>3</span></div>".to_string(),
            format!("<div style='display:flex;gap:8px'><div style='border:1px solid #444'>Before: {PROSE}</div><div style='border:1px solid #444'>After</div></div>"),
            "<div style='height:90px;background:linear-gradient(#f4a261,#264653)'></div>".to_string(),
            "<span style='font:800 22px Georgia,serif'>Josip Mužić</span>".to_string(),
            "<span style='color:#e7835f'>Experience</span>".to_string(),
            "<span style='color:var(--color-danger)'>Delete</span>".to_string(),
            "<table><tr><td style='background:#e11'>Mon</td><td style='background:#1a1'>Tue</td></tr></table>".to_string(),
            "<div style='padding:8px;font-size:13px'><div>Petra Juric</div><div style='opacity:.55'>to joe@work</div></div>".to_string(),
            // A designed card longer than a specimen: one box, parts styled apart.
            format!("<div style='background:#0A0A0B;color:#EDEDEF;padding:14px'><b>Ivan</b><span style='color:#96969F'>Trnje</span><div style='margin-top:10px;color:#96969F'>{PROSE}</div></div>"),
            format!("<style>.a{{display:flex}}.b{{border:1px solid #444}}</style><div class='a'><div class='b'>{PROSE}</div></div>"),
        ];
        for html in &cases {
            assert!(!is_text_only(html), "should be a visual: {html}");
        }
    }
}

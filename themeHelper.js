const Gio = imports.gi.Gio;
const St = imports.gi.St;

function getLuminance(color) {
    return (0.299 * color.red + 0.587 * color.green + 0.114 * color.blue) / 255.0;
}

function getSaturation(color) {
    const r = color.red / 255.0;
    const g = color.green / 255.0;
    const b = color.blue / 255.0;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max === 0) return 0;
    return (max - min) / max;
}

function clampByte(v) {
    return Math.max(0, Math.min(255, Math.round(v)));
}

function toHex(r, g, b) {
    const h = (n) => clampByte(n).toString(16).padStart(2, '0');
    return `#${h(r)}${h(g)}${h(b)}`;
}

function mixRgb(rgb, target, factor) {
    return {
        r: clampByte(rgb.r + (target - rgb.r) * factor),
        g: clampByte(rgb.g + (target - rgb.g) * factor),
        b: clampByte(rgb.b + (target - rgb.b) * factor)
    };
}

function probeThemeNode(styleClass, pseudoClass, reader) {
    if (!global.stage) return null;
    const probe = new St.Widget({
        style_class: styleClass,
        reactive: false,
        opacity: 0,
        width: 0,
        height: 0
    });
    if (pseudoClass) {
        probe.add_style_pseudo_class(pseudoClass);
    }
    try {
        global.stage.add_child(probe);
        probe.ensure_style();
        const node = probe.get_theme_node();
        return reader(node);
    } catch (e) {
        return null;
    } finally {
        if (probe.get_parent()) {
            probe.get_parent().remove_child(probe);
        }
        probe.destroy();
    }
}

function detectIsDark(panelActor) {
    try {
        if (panelActor && panelActor.realized) {
            const bg = panelActor.get_theme_node().get_background_color();
            if (bg && bg.alpha >= 30) {
                return getLuminance(bg) < 0.5;
            }
        }
    } catch (e) {
        // Fall through to theme probes
    }

    const panelBg = probeThemeNode('panel-bottom', null, (node) => node.get_background_color());
    if (panelBg && panelBg.alpha >= 30) {
        return getLuminance(panelBg) < 0.5;
    }

    const menuBg = probeThemeNode('menu', null, (node) => node.get_background_color());
    if (menuBg && menuBg.alpha >= 30) {
        return getLuminance(menuBg) < 0.5;
    }

    try {
        const schemaSource = Gio.SettingsSchemaSource.get_default();
        if (schemaSource && schemaSource.lookup('org.x.apps.portal', true)) {
            const portal = new Gio.Settings({ schema_id: 'org.x.apps.portal' });
            const scheme = portal.get_string('color-scheme');
            if (scheme === 'prefer-dark') return true;
            if (scheme === 'prefer-light') return false;
        }
    } catch (e) {
        // Ignore if schema unavailable
    }

    try {
        const themeSettings = new Gio.Settings({ schema_id: 'org.cinnamon.theme' });
        const name = (themeSettings.get_string('name') || '').toLowerCase();
        if (name.includes('dark')) return true;
        if (name.includes('light')) return false;
    } catch (e) {
        // Ignore
    }

    return true;
}

function isUsableAccent(color) {
    return color && color.alpha >= 120 && getSaturation(color) >= 0.12;
}

function detectAccentRgb(isDark) {
    const probes = [
        () => probeThemeNode('grouped-window-list-badge', null, (node) => node.get_background_color()),
        () => probeThemeNode('slider', null, (node) => {
            const [found, color] = node.lookup_color('-slider-active-background-color', false);
            return found ? color : null;
        }),
        () => probeThemeNode('grouped-window-list-item-box', 'active', (node) => node.get_border_color(St.Side.BOTTOM)),
        () => probeThemeNode('calendar-day-base', 'hover', (node) => node.get_background_color()),
        () => probeThemeNode('sound-button', 'active', (node) => node.get_background_color()),
        () => probeThemeNode('window-border', null, (node) => node.get_border_color(St.Side.TOP))
    ];

    for (const runProbe of probes) {
        const color = runProbe();
        if (isUsableAccent(color)) {
            return { r: color.red, g: color.green, b: color.blue };
        }
    }

    // Fallback Fluent blue if active theme is completely monochrome
    return isDark ? { r: 96, g: 205, b: 255 } : { r: 0, g: 103, b: 192 };
}

function adjustForPillContrast(rgb, isDark) {
    const lum = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255.0;
    if (isDark && lum < 0.34) {
        return mixRgb(rgb, 255, 0.30);
    }
    if (!isDark && lum > 0.72) {
        return mixRgb(rgb, 0, 0.28);
    }
    return rgb;
}

var detectSystemTheme = function(panelActor) {
    const isDark = detectIsDark(panelActor);
    const accent = detectAccentRgb(isDark);
    const pill = adjustForPillContrast(accent, isDark);
    const accentLum = (0.299 * accent.r + 0.587 * accent.g + 0.114 * accent.b) / 255.0;

    return {
        isDark,
        themeClass: isDark ? 'fluent-dark' : 'fluent-light',
        accent,
        pill,
        accentHex: toHex(accent.r, accent.g, accent.b),
        pillAccentHex: toHex(pill.r, pill.g, pill.b),
        accentRgba: (a) => `rgba(${accent.r}, ${accent.g}, ${accent.b}, ${a})`,
        pillRgba: (a) => `rgba(${pill.r}, ${pill.g}, ${pill.b}, ${a})`,
        inactivePillColor: isDark ? 'rgba(255, 255, 255, 0.55)' : 'rgba(0, 0, 0, 0.42)',
        attentionPillColor: isDark ? '#ff9f43' : '#d86410',
        badgeFgColor: accentLum > 0.62 ? '#181818' : '#ffffff'
    };
};

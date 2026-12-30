const Cinnamon = imports.gi.Cinnamon;
const Meta = imports.gi.Meta;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;
const St = imports.gi.St;
const Main = imports.ui.main;
const DND = imports.ui.dnd;
const Tooltips = imports.ui.tooltips;
const PopupMenu = imports.ui.popupMenu;
const Mainloop = imports.mainloop;
const {SignalManager} = imports.misc.signalManager;
const {unref} = imports.misc.util;

const UUID = 'fluent-window-list@tylerlmelton';
const Me = typeof imports.ui.extension.getCurrentExtension === 'function'
    ? imports.ui.extension.getCurrentExtension()
    : {
        imports: imports.ui.appletManager.applets[UUID],
        get meta() {
            const ext = imports.ui.extension.getExtension(UUID);
            return ext ? ext.meta : (imports.ui.appletManager.appletMeta[UUID] || {});
        }
    };
const {createStore} = Me.imports.state;
const {AppMenuButtonRightClickMenu, HoverMenuController, AppThumbnailHoverMenu} = Me.imports.menus;
const {
    FLASH_INTERVAL,
    FLASH_MAX_COUNT,
    MAX_BUTTON_WIDTH,
    BUTTON_BOX_ANIMATION_TIME,
    RESERVE_KEYS,
    TitleDisplay
} = Me.imports.constants;

const PILL_THICKNESS = 3;
const PILL_LENGTH_RUNNING = 6;
const PILL_LENGTH_FOCUSED = 16;
const CARD_INSET = 3;
const STACK_PEEK = 3;

const allocateActor = Clutter.Actor.prototype.allocate.length === 2
    ? (actor, box, flags = 0) => actor.allocate(box, flags)
    : (actor, box) => actor.allocate(box);
const HAS_WINDOW_ICON_NAME = 'icon_name' in Meta.Window.prototype;

const _reLetterRtl = new RegExp("\\p{Script=Hebrew}|\\p{Script=Arabic}", "u");
const _reLetter = new RegExp("\\p{L}", "u");
const getTextDirection = function(text) {
    for (const l of text) {
        if (l.match(_reLetterRtl))
            return Clutter.TextDirection.RTL;
        if (l.match(_reLetter))
            return Clutter.TextDirection.LTR;
    }
    return Clutter.TextDirection.None;
}

// returns [x1,x2] so that the area between x1 and x2 is
// centered in length

const center = function(length, naturalLength) {
    const maxLength = Math.min(length, naturalLength);
    const x1 = Math.floor((length - maxLength) / 2);
    const x2 = x1 + maxLength;
    return [x1, x2];
};

const getFocusState = function(metaWindow) {
    if (!metaWindow || metaWindow.minimized) {
        return false;
    }

    if (metaWindow.appears_focused) {
        return true;
    }

    if (global.display.focus_window && metaWindow.is_ancestor_of_transient(global.display.focus_window))
        return true;

    return false;
};

var AppGroup = class AppGroup {
    constructor(params) {
        this.state = params.state;
        this.workspaceState = params.workspaceState;
        this.groupState = createStore({
            app: params.app,
            appId: params.appId,
            appName: params.app.get_name(),
            appInfo: params.app.get_app_info(),
            metaWindows: params.metaWindows || [],
            windowCount: params.metaWindows ? params.metaWindows.length : 0,
            lastFocused: params.metaWindow || null,
            isFavoriteApp: !params.metaWindow ? true : params.isFavoriteApp === true,
            willUnmount: false,
            tooltip: null,
            // Not to be confused with the vertical thumbnail setting, this is for overriding horizontal
            // orientation when there are too many thumbnails to fit the monitor without making them tiny.
            verticalThumbs: false,
            groupReady: false,
            thumbnailMenuEntered: false,
            fileDrag: false,
            pressed: true
        });

        this.groupState.connect({
            isFavoriteApp: () => this.handleFavorite(true),
            getActor: () => this.actor,
            launchNewInstance: (...args) => this.launchNewInstance(...args),
            checkFocusStyle: () => this.checkFocusStyle()
        });

        this.signals = new SignalManager(null);
        this.stateConnectId = this.state.connect({
            themeInfo: () => this.applyTheme()
        });
        this.appKeyTimeout = 0;
        this.flashTimer = 0;

        // TODO: This needs to be in state so it can be updated more reliably.
        this.labelVisiblePref = this.state.settings.titleDisplay !== TitleDisplay.None && this.state.isHorizontal;
        this.drawLabel = this.labelVisiblePref;
        this.progress = 0;
        this._isStacked = false;
        this._cardBox = new Clutter.ActorBox();

        this.actor = new Cinnamon.GenericContainer({
            name: 'appButton',
            style_class: 'fluent-window-list-item-box',
            important: true,
            reactive: !this.state.panelEditMode,
            can_focus: true,
            track_hover: true
        });
        this.actor._delegate = this;

        // Multi-window stacked backplate (behind primary card)
        this.stackPlate = new St.Widget({
            style_class: 'fluent-stack-plate',
            reactive: false,
            important: true,
            show_on_set_parent: false
        });
        this.actor.add_child(this.stackPlate);

        // Primary rounded Windows 11 taskbar tile surface
        this.cardBg = new St.Widget({
            style_class: 'fluent-card-bg',
            reactive: false,
            important: true
        });
        this.actor.add_child(this.cardBg);

        this.progressOverlay = new St.Widget({
            name: 'progressOverlay',
            style_class: 'fluent-progress',
            reactive: false,
            important: true,
            show_on_set_parent: false
        });
        this.actor.add_child(this.progressOverlay);

        // Create the app button icon, pill indicator, badges, and text label for titleDisplay
        this.iconBox = new Cinnamon.Slicer({name: 'appMenuIcon'});
        this.iconBox.set_pivot_point(0.5, 0.5);
        this.actor.add_child(this.iconBox);
        this.setActorAttributes(null, params.metaWindow);

        // Windows 11 animated edge pill indicator
        this.indicator = new St.Widget({
            style_class: 'fluent-indicator',
            reactive: false,
            important: true
        });
        this.indicatorBox = new St.Bin({
            reactive: false,
            x_align: St.Align.MIDDLE,
            y_align: St.Align.MIDDLE,
            show_on_set_parent: false,
            child: this.indicator
        });
        this.actor.add_child(this.indicatorBox);

        this.windowsBadge = new St.BoxLayout({
            style_class: 'fluent-window-list-badge',
            important: true,
            x_align: St.Align.MIDDLE,
            y_align: St.Align.MIDDLE,
            show_on_set_parent: false,
        });
        this.windowsBadgeLabel = new St.Label({
            style_class: 'fluent-window-list-number-label',
            important: true,
            text: ''
        });
        this.windowsBadgeLabel.clutter_text.ellipsize = false;
        this.windowsBadge.add(this.windowsBadgeLabel, {
            x_align: St.Align.START,
            y_align: St.Align.START,
        });
        this.actor.add_child(this.windowsBadge);
        this.windowsBadge.set_text_direction(St.TextDirection.LTR);

        this.notificationsBadge = new St.BoxLayout({
            style_class: 'fluent-window-list-notifications-badge',
            important: true,
            x_align: St.Align.MIDDLE,
            y_align: St.Align.MIDDLE,
            show_on_set_parent: false,
        });
        this.notificationsBadgeLabel = new St.Label({
            style_class: 'fluent-window-list-notifications-badge-label',
            important: true,
            text: ''
        });
        this.notificationsBadgeLabel.clutter_text.ellipsize = false;
        this.notificationsBadge.add(this.notificationsBadgeLabel, {
            x_align: St.Align.START,
            y_align: St.Align.START,
        });
        this.actor.add_child(this.notificationsBadge);
        this.notificationsBadge.set_text_direction(St.TextDirection.LTR);

        this.label = new St.Label({
            style_class: 'fluent-window-list-button-label',
            important: true,
            text: '',
            x_align: St.Align.START,
            show_on_set_parent: this.state.settings.titleDisplay > 1
        });
        this.actor.add_child(this.label);

        this.shortcutBadgeLabel = new St.Label({
            style_class: 'fluent-shortcut-badge-label',
            important: true,
            text: ''
        });
        this.shortcutBadgeLabel.clutter_text.ellipsize = false;
        this.shortcutBadge = new St.Bin({
            style_class: 'fluent-shortcut-badge',
            reactive: false,
            important: true,
            x_align: St.Align.MIDDLE,
            y_align: St.Align.MIDDLE,
            show_on_set_parent: false,
            child: this.shortcutBadgeLabel
        });
        this.actor.add_child(this.shortcutBadge);

        this.groupState.set({tooltip: new Tooltips.PanelItemTooltip({actor: this.actor}, '', this.state.orientation)});

        this._draggable = new DND._Draggable(this.actor);
        this._draggable.inhibit = !this.state.settings.enableDragging;

        this.signals.connect(this.actor, 'get-preferred-width', (...args) => this.getPreferredWidth(...args));
        this.signals.connect(this.actor, 'get-preferred-height', (...args) => this.getPreferredHeight(...args));
        this.signals.connect(this.actor, 'allocate', (...args) => this.allocate(...args));
        this.signals.connect(this.actor, 'enter-event', (...args) => this.onEnter(...args));
        this.signals.connect(this.actor, 'leave-event', (...args) => this.onLeave(...args));
        this.signals.connect(this.actor, 'button-release-event', (...args) => this.onAppButtonRelease(...args));
        this.signals.connect(this.actor, 'button-press-event', (...args) => this.onAppButtonPress(...args));
        this.signals.connect(this._draggable, 'drag-begin', (...args) => this.onDragBegin(...args));
        this.signals.connect(this._draggable, 'drag-cancelled', (...args) => this.onDragCancelled(...args));

        this.calcWindowNumber();
        this.on_orientation_changed(true);
        this.handleFavorite();
        this.applyTheme();
    }

    initThumbnailMenu() {
        this.hoverMenuManager = new HoverMenuController(this.actor, this.groupState);

        this.hoverMenu = new AppThumbnailHoverMenu(this.state, this.groupState);
        this.hoverMenu.actor.hide();

        Main.layoutManager.trackChrome(this.hoverMenu.actor, {
            affectsInputRegion: true,
            affectsStruts: false
        });

        this.hoverMenu.setVerticalSetting();
        this.hoverMenu.actor.set_style_class_name('');
        this.hoverMenu.box.set_important(true);
        this.hoverMenu.box.set_style_class_name('fluent-window-list-thumbnail-menu');
        this.hoverMenu.applyTheme();
        this.hoverMenuManager.addMenu(this.hoverMenu);
        this.signals.connect(this.hoverMenu.actor, 'enter-event',
            (...args) => this.hoverMenu.onMenuEnter.call(this.hoverMenu, ...args));
        this.signals.connect(this.hoverMenu.actor, 'leave-event',
            (...args) => this.hoverMenu.onMenuLeave.call(this.hoverMenu, ...args));
        this.signals.connect(this.hoverMenu.actor, 'key-release-event',
            (...args) => this.hoverMenu.onKeyRelease.call(this.hoverMenu, ...args));
        this.signals.connect(this.hoverMenu.actor, 'scroll-event',
            (c, e) => this.state.trigger('cycleWindows', e, this.actor._delegate));
        this.signals.connect(this.hoverMenu.box, 'key-press-event',
            (...args) => this.hoverMenu.onKeyPress.call(this.hoverMenu, ...args));
    }

    initRightClickMenu() {
        const {state, groupState, actor} = this;
        this.rightClickMenu = new AppMenuButtonRightClickMenu({
            state,
            groupState,
            actor
        }, this.state.orientation);
        this.rightClickMenuManager = new PopupMenu.PopupMenuManager({actor});
        this.rightClickMenuManager.addMenu(this.rightClickMenu);
    }

    applyTheme() {
        if (!this.actor || this.actor.is_finalized()) return;
        const theme = this.state.themeInfo;
        if (!theme) return;

        const badgeStyle = `background-color: ${theme.accentHex};`;
        const badgeLabelStyle = `color: ${theme.badgeFgColor};`;
        if (this.windowsBadge) {
            this.windowsBadge.style = badgeStyle;
            this.windowsBadgeLabel.style = badgeLabelStyle;
        }
        if (this.notificationsBadge) {
            this.notificationsBadge.style = badgeStyle;
            this.notificationsBadgeLabel.style = badgeLabelStyle;
        }
        if (this.progressOverlay) {
            this.progressOverlay.style = `background-color: ${theme.pillAccentHex};`;
        }
        if (this.shortcutBadge) {
            this.shortcutBadge.style = `border-color: ${theme.pillAccentHex};`;
        }
        this.updateIndicator(false);

        if (this.hoverMenu) {
            this.hoverMenu.applyTheme();
        }
        if (this.rightClickMenu) {
            this.rightClickMenu.applyTheme();
        }
    }

    updateStackedState() {
        if (!this.stackPlate || this.actor.is_finalized()) return;
        const shouldStack = this.state.settings.enableStackedCards !== false
            && this.groupState.metaWindows.length > 1;
        if (shouldStack !== this._isStacked) {
            this._isStacked = shouldStack;
            if (shouldStack) {
                this.actor.add_style_class_name('fluent-stacked');
                this.stackPlate.show();
            } else {
                this.actor.remove_style_class_name('fluent-stacked');
                this.stackPlate.hide();
            }
            this.actor.queue_relayout();
        }
    }

    updateIndicator(animate = true) {
        if (!this.indicator || !this.indicatorBox || this.actor.is_finalized()) return;

        const hasWindows = this.groupState.metaWindows && this.groupState.metaWindows.length > 0;
        if (!hasWindows) {
            this.indicatorBox.hide();
            return;
        }

        const theme = this.state.themeInfo;
        const scale = global.ui_scale;
        const isFocused = this.actor.has_style_pseudo_class('focus')
            || this.groupState.metaWindows.some(w => getFocusState(w));
        const needsAttention = !!this._needsAttention;

        const thickness = Math.round(PILL_THICKNESS * scale);
        const targetLength = Math.round(
            ((isFocused || needsAttention) ? PILL_LENGTH_FOCUSED : PILL_LENGTH_RUNNING) * scale
        );

        let pillColor;
        if (needsAttention) {
            pillColor = theme ? theme.attentionPillColor : '#ff9f43';
        } else if (isFocused) {
            pillColor = theme ? theme.pillAccentHex : '#60cdff';
        } else {
            pillColor = theme ? theme.inactivePillColor : 'rgba(255, 255, 255, 0.55)';
        }

        this.indicator.style = `background-color: ${pillColor};`;
        this.indicatorBox.show();

        const shouldAnimate = animate && this.indicator.realized;
        this.indicator.remove_all_transitions();

        if (this.state.isHorizontal) {
            this.indicator.height = thickness;
            if (shouldAnimate && this.indicator.width > 0) {
                this.indicator.ease({
                    width: targetLength,
                    duration: 150,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD
                });
            } else {
                this.indicator.width = targetLength;
            }
        } else {
            this.indicator.width = thickness;
            if (shouldAnimate && this.indicator.height > 0) {
                this.indicator.ease({
                    height: targetLength,
                    duration: 150,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD
                });
            } else {
                this.indicator.height = targetLength;
            }
        }
    }

    on_orientation_changed(fromInit) {
        this.actor.set_style_class_name('fluent-window-list-item-box');
        if (this._isStacked) {
            this.actor.add_style_class_name('fluent-stacked');
        }
        if (this.state.orientation === St.Side.TOP) {
            this.actor.add_style_class_name('top');
        } else if (this.state.orientation === St.Side.BOTTOM) {
            this.actor.add_style_class_name('bottom');
        } else if (this.state.orientation === St.Side.LEFT) {
            this.actor.add_style_class_name('left');
        } else if (this.state.orientation === St.Side.RIGHT) {
            this.actor.add_style_class_name('right');
        }

        if (this.state.appletReady && !fromInit) {
            this.setActorAttributes();
        }

        this.updateIndicator(false);

        if (fromInit) this.groupState.set({groupReady: true});
    }

    setActorAttributes(iconSize, metaWindow) {
        if (!iconSize) {
            iconSize = this.state.trigger('getPanelIconSize');
        }
        this.iconSize = iconSize;

        this.actor.style = null;

        const panelHeight = this.state.trigger('getPanelHeight');

        if (this.state.isHorizontal) {
            this.actor.height = panelHeight;
        }
        this.setIcon(metaWindow);
        this.setIconPadding(panelHeight);
        this.setMargin();
        this.updateIndicator(false);
    }

    setIconPadding(panelHeight) {
        this.iconBox.style = 'padding: 0px';
        if (!this.state.isHorizontal) return;
        this.actor.style = 'padding-left: 0px; padding-right: 0px;';
    }

    setMargin() {
        const gap = Math.max(1, Math.round(2 * global.ui_scale));
        const existingStyle = this.actor.style ? this.actor.style : '';
        if (this.state.isHorizontal) {
            this.actor.style = `${existingStyle}margin-left: ${gap}px; margin-right: ${gap}px;`;
        } else {
            this.actor.style = `${existingStyle}margin-top: ${gap}px; margin-bottom: ${gap}px;`;
        }
    }

    setIcon(metaWindow) {
        let icon;

        if (this.groupState.app) {
            if (metaWindow && (!this.state.settings.groupApps || this.groupState.app.is_window_backed())) {
                icon = this.groupState.app.create_icon_texture_for_window(this.iconSize, metaWindow);
            } else {
                icon = this.groupState.app.create_icon_texture(this.iconSize);
            }
        } else {
            icon = new St.Icon({
                icon_name: 'application-x-executable',
                icon_type: St.IconType.FULLCOLOR,
                icon_size: this.iconSize
            });
        }

        if (icon instanceof St.Icon) {
            let gicon = icon.get_gicon();
            if (gicon?.get_names) {
                let iconTheme = Gtk.IconTheme.get_default();
                let hasAnyIcon = gicon.get_names()
                    .some(name => iconTheme.lookup_icon(name, icon.icon_size, 0));
                if (!hasAnyIcon) {
                    icon = new St.Icon({
                        icon_name: 'application-x-executable',
                        icon_size: this.iconSize,
                        icon_type: St.IconType.FULLCOLOR
                    });
                }
            }
        }

        const oldChild = this.iconBox.get_child();
        this.iconBox.set_child(icon);

        if (oldChild) oldChild.destroy();
    }

    setText(text) {
        if (text
            && (typeof text === 'string' || text instanceof String)
            && text.length > 0 && this.label) {
            this.label.set_text(text);
        }
    }

    getAttention() {
        if (this._needsAttention) return;

        this._needsAttention = true;
        this.flashButton();
    }

    flashButton() {
        if (!this._needsAttention || !this.actor || this.flashTimer)
            return;

        if (!this.groupState.groupReady && this.groupState.isFavoriteApp)
            return;

        let counter = 0;
        const sc = "fluent-window-list-item-demands-attention";
        this.updateIndicator(true);

        this.flashTimer = Mainloop.timeout_add(FLASH_INTERVAL, () => {
            if (!this._needsAttention) {
                this.flashTimer = 0;
                return GLib.SOURCE_REMOVE;
            }

            if (this.actor.has_style_class_name(sc)) {
                this.actor.add_style_class_name("active");
                this.actor.remove_style_class_name(sc);
            }
            else {
                this.actor.remove_style_class_name("active");
                this.actor.add_style_class_name(sc);
            }

            const continueFlashing = (counter++ < FLASH_MAX_COUNT);
            if (!continueFlashing) {
                this.flashTimer = 0;
                this.actor.add_style_class_name(sc);
            }
            return continueFlashing;
        });
    }

    getPreferredWidth(actor, forHeight, alloc) {
        const [iconMinSize, iconNaturalSize] = this.iconBox.get_preferred_width(forHeight);
        const [labelMinSize, labelNaturalSize] = this.label.get_preferred_width(forHeight);
        const {appId} = this.groupState;
        const scale = global.ui_scale;
        const stackExtra = this._isStacked ? Math.round(STACK_PEEK * scale) : 0;

        const allocateForLabel = this.labelVisiblePref ||
                            (this.state.settings.titleDisplay == TitleDisplay.Focused &&
                            this.workspaceState.lastFocusedApp === appId);

        if (this.state.orientation === St.Side.TOP || this.state.orientation === St.Side.BOTTOM) {
            if (allocateForLabel && this.groupState.metaWindows.length > 0) {
                const max = this.labelVisiblePref ? labelNaturalSize + iconNaturalSize + 10 * scale : 0;
                alloc.natural_size = Math.min(iconNaturalSize + Math.max(max, labelNaturalSize), MAX_BUTTON_WIDTH * scale) + stackExtra;
            } else {
                const iconWidth = this.iconSize ? this.iconSize * scale : iconNaturalSize;
                const buttonPad = (this.state.settings.buttonPadding !== undefined ? this.state.settings.buttonPadding : 16) * scale;
                alloc.natural_size = Math.round(iconWidth + buttonPad + stackExtra);
            }
            alloc.min_size = alloc.natural_size;
        } else {
            alloc.natural_size = this.state.trigger('getPanelHeight');
            alloc.min_size = 1 * scale;
        }
    }

    getPreferredHeight(actor, forWidth, alloc) {
        let [iconMinSize, iconNaturalSize] = this.iconBox.get_preferred_height(forWidth);
        let [labelMinSize, labelNaturalSize] = this.label.get_preferred_height(forWidth);
        if (!this.state.isHorizontal) {
            const scale = global.ui_scale;
            const iconHeight = this.iconSize ? this.iconSize * scale : iconNaturalSize;
            const buttonPad = (this.state.settings.buttonPadding !== undefined ? this.state.settings.buttonPadding : 16) * scale;
            const stackExtra = this._isStacked ? Math.round(STACK_PEEK * scale) : 0;
            alloc.natural_size = Math.round(iconHeight + buttonPad + stackExtra);
        } else {
            alloc.natural_size = Math.max(iconNaturalSize, labelNaturalSize);
        }
        alloc.min_size = alloc.natural_size;
    }

    allocate(actor, box, flags = 0) {
        const scale = global.ui_scale;
        const inset = Math.round(CARD_INSET * scale);
        const stackPeek = this._isStacked ? Math.round(STACK_PEEK * scale) : 0;
        const cardBox = new Clutter.ActorBox();
        const stackBox = new Clutter.ActorBox();
        const indBox = new Clutter.ActorBox();
        const childBox = new Clutter.ActorBox();
        const windowBadgeBox = new Clutter.ActorBox();
        const notifBadgeBox = new Clutter.ActorBox();
        const direction = this.actor.get_text_direction();

        // Compute primary Fluent card box & optional stacked card behind it
        if (this.state.isHorizontal) {
            cardBox.x1 = box.x1;
            cardBox.x2 = Math.max(box.x1, box.x2 - stackPeek);
            cardBox.y1 = box.y1 + inset;
            cardBox.y2 = Math.max(cardBox.y1, box.y2 - inset);

            if (this._isStacked) {
                stackBox.x1 = Math.min(box.x2, box.x1 + Math.round(4 * scale));
                stackBox.x2 = box.x2;
                stackBox.y1 = cardBox.y1 + Math.round(2 * scale);
                stackBox.y2 = Math.max(stackBox.y1, cardBox.y2 - Math.round(2 * scale));
            }
        } else {
            cardBox.x1 = box.x1 + inset;
            cardBox.x2 = Math.max(cardBox.x1, box.x2 - inset);
            cardBox.y1 = box.y1;
            cardBox.y2 = Math.max(box.y1, box.y2 - stackPeek);

            if (this._isStacked) {
                stackBox.x1 = cardBox.x1 + Math.round(2 * scale);
                stackBox.x2 = Math.max(stackBox.x1, cardBox.x2 - Math.round(2 * scale));
                stackBox.y1 = Math.min(box.y2, box.y1 + Math.round(4 * scale));
                stackBox.y2 = box.y2;
            }
        }

        this._cardBox = cardBox;
        allocateActor(this.cardBg, cardBox, flags);
        if (this._isStacked) {
            allocateActor(this.stackPlate, stackBox, flags);
        } else {
            allocateActor(this.stackPlate, new Clutter.ActorBox(), flags);
        }

        const cardWidth = cardBox.x2 - cardBox.x1;
        const cardHeight = cardBox.y2 - cardBox.y1;

        // Allocate the Windows 11 edge pill indicator container inside cardBox
        const pillThick = Math.round(PILL_THICKNESS * scale);
        const pillMargin = Math.round(1 * scale);
        if (this.state.orientation === St.Side.TOP) {
            indBox.x1 = cardBox.x1;
            indBox.x2 = cardBox.x2;
            indBox.y1 = cardBox.y1 + pillMargin;
            indBox.y2 = Math.min(cardBox.y2, indBox.y1 + pillThick);
        } else if (this.state.orientation === St.Side.BOTTOM) {
            indBox.x1 = cardBox.x1;
            indBox.x2 = cardBox.x2;
            indBox.y2 = cardBox.y2 - pillMargin;
            indBox.y1 = Math.max(cardBox.y1, indBox.y2 - pillThick);
        } else if (this.state.orientation === St.Side.LEFT) {
            indBox.x1 = cardBox.x1 + pillMargin;
            indBox.x2 = Math.min(cardBox.x2, indBox.x1 + pillThick);
            indBox.y1 = cardBox.y1;
            indBox.y2 = cardBox.y2;
        } else {
            indBox.x2 = cardBox.x2 - pillMargin;
            indBox.x1 = Math.max(cardBox.x1, indBox.x2 - pillThick);
            indBox.y1 = cardBox.y1;
            indBox.y2 = cardBox.y2;
        }
        allocateActor(this.indicatorBox, indBox, flags);

        // Allocate icon centered within cardBox (with subtle optical offset away from the pill)
        const [minWidth, minHeight, naturalWidth, naturalHeight] = this.iconBox.get_preferred_size();
        const iconYPadding = Math.floor(Math.max(0, cardHeight - naturalHeight) / 2);
        const opticalY = this.state.orientation === St.Side.BOTTOM
            ? -Math.round(1 * scale)
            : (this.state.orientation === St.Side.TOP ? Math.round(1 * scale) : 0);

        this.drawLabel = this.labelVisiblePref && cardWidth >= naturalWidth + 10 * scale;

        childBox.y1 = Math.max(cardBox.y1, cardBox.y1 + iconYPadding + opticalY);
        childBox.y2 = Math.min(cardBox.y2, childBox.y1 + Math.min(naturalHeight, cardHeight));

        if (this.drawLabel && this.groupState.metaWindows.length > 0) {
            childBox.x1 = direction === Clutter.TextDirection.LTR ?
                cardBox.x1 + Math.round(8 * scale) : Math.max(cardBox.x1, cardBox.x2 - Math.round(8 * scale) - naturalWidth);
            childBox.x2 = Math.min(childBox.x1 + naturalWidth, cardBox.x2);
        } else {
            const [cx1, cx2] = center(cardWidth, naturalWidth);
            childBox.x1 = cardBox.x1 + cx1;
            childBox.x2 = cardBox.x1 + cx2;
        }

        allocateActor(this.iconBox, childBox, flags);

        // Set windows badge position
        const windowBadgeOffset = 3 * scale;
        const windowBadgeXCenter = this.iconBox.x + windowBadgeOffset;
        const windowBadgeYCenter = this.iconBox.y + windowBadgeOffset;
        const [wLabelMinWidth, wLabelMinHeight, wLabelNaturalWidth, wLabelNaturalHeight] = this.windowsBadgeLabel.get_preferred_size();
        const windowBadgesize = Math.max(wLabelNaturalWidth, wLabelNaturalHeight);
        windowBadgeBox.x1 = Math.max(windowBadgeXCenter - Math.floor(windowBadgesize / 2), 0);
        windowBadgeBox.x2 = windowBadgeBox.x1 + windowBadgesize;
        windowBadgeBox.y1 = Math.max(windowBadgeYCenter - Math.floor(windowBadgesize / 2), 0);
        windowBadgeBox.y2 = windowBadgeBox.y1 + windowBadgesize;
        const windowLabelPosX = Math.floor((windowBadgesize - wLabelNaturalWidth) / 2);
        const windowLabelPosY = Math.floor((windowBadgesize - wLabelNaturalHeight) / 2);
        this.windowsBadgeLabel.set_anchor_point(-windowLabelPosX, -windowLabelPosY);
        this.windowsBadge.set_size(windowBadgesize, windowBadgesize);
        allocateActor(this.windowsBadge, windowBadgeBox, flags);

        // Set notifications badge position
        const notifBadgeOffset = 3 * scale;
        const notifBadgeXCenter = this.iconBox.x + this.iconBox.width - notifBadgeOffset;
        const notifBadgeYCenter = this.iconBox.y + notifBadgeOffset;
        const [nLabelMinWidth, nLabelMinHeight, nLabelNaturalWidth, nLabelNaturalHeight] = this.notificationsBadgeLabel.get_preferred_size();
        const notifBadgesize = Math.max(nLabelNaturalWidth, nLabelNaturalHeight);
        notifBadgeBox.x2 = Math.min(notifBadgeXCenter + Math.floor(notifBadgesize / 2), cardBox.x2);
        notifBadgeBox.x1 = notifBadgeBox.x2 - notifBadgesize;
        notifBadgeBox.y1 = Math.max(notifBadgeYCenter - Math.floor(notifBadgesize / 2), 0);
        notifBadgeBox.y2 = notifBadgeBox.y1 + notifBadgesize;
        const notifLabelPosX = Math.floor((notifBadgesize - nLabelNaturalWidth) / 2);
        const notifLabelPosY = Math.floor((notifBadgesize - nLabelNaturalHeight) / 2);
        this.notificationsBadgeLabel.set_anchor_point(-notifLabelPosX, -notifLabelPosY);
        this.notificationsBadge.set_size(notifBadgesize, notifBadgesize);
        allocateActor(this.notificationsBadge, notifBadgeBox, flags);

        // Set label position
        if (this.drawLabel) {
            const textDirection = getTextDirection(this.label.get_text());
            const labelNaturalHeight = this.label.get_preferred_size()[3];
            const labelYPadding = Math.floor(Math.max(0, cardHeight - labelNaturalHeight) / 2);

            childBox.y1 = cardBox.y1 + labelYPadding;
            childBox.y2 = childBox.y1 + Math.min(labelNaturalHeight, cardHeight);

            const labelPadding = 8 * scale;

            if (direction === Clutter.TextDirection.LTR) {
                childBox.x1 = Math.min(this.iconBox.x + this.iconBox.width, cardBox.x2);
                childBox.x2 = Math.max(childBox.x1, cardBox.x2 - labelPadding);
            } else {
                childBox.x1 = Math.min(cardBox.x1 + labelPadding, this.iconBox.x);
                childBox.x2 = this.iconBox.x;
            }

            if (textDirection === St.TextDirection.LTR)
                this.label.set_style('text-align: left;');
            else if (textDirection === St.TextDirection.RTL)
                this.label.set_style('text-align: right;');
            else
                if (direction === Clutter.TextDirection.LTR)
                    this.label.set_style('text-align: left;');
                else
                    this.label.set_style('text-align: right;');

            allocateActor(this.label, childBox, flags);
        } else {
            allocateActor(this.label, new Clutter.ActorBox(), flags);
        }

        // Set Super+<number> shortcut keycap overlay badge position (centered over icon)
        if (this.shortcutBadge) {
            const [sMinW, sMinH, sNatW, sNatH] = this.shortcutBadge.get_preferred_size();
            const sWidth = Math.max(Math.round(18 * scale), sNatW);
            const sHeight = Math.max(Math.round(18 * scale), sNatH);
            const iconCenterX = Math.round(this.iconBox.x + this.iconBox.width / 2);
            const iconCenterY = Math.round(this.iconBox.y + this.iconBox.height / 2);
            const sBox = new Clutter.ActorBox();
            sBox.x1 = Math.max(cardBox.x1, Math.floor(iconCenterX - sWidth / 2));
            sBox.x2 = Math.min(cardBox.x2, sBox.x1 + sWidth);
            sBox.y1 = Math.max(cardBox.y1, Math.floor(iconCenterY - sHeight / 2));
            sBox.y2 = Math.min(cardBox.y2, sBox.y1 + sHeight);
            allocateActor(this.shortcutBadge, sBox, flags);
        }

        // Call set_icon_geometry for support of Cinnamon's minimize animation
        if (this.groupState.metaWindows.length > 0 && this.actor.realized) {
            const rect = new Meta.Rectangle();
            [rect.x, rect.y] = this.actor.get_transformed_position();
            [rect.width, rect.height] = this.actor.get_transformed_size();
            this.groupState.metaWindows.forEach( metaWindow => {
                if (metaWindow) {
                    metaWindow.set_icon_geometry(rect);
                }
            });
        }

        if (this.progressOverlay.visible) this.allocateProgress(null, flags);
    }

    showLabel(animate = false) {
        if (this.labelVisiblePref
            || !this.label
            || !this.state.isHorizontal) {
            return;
        }

        // hideLabel() hides the label, so unrealized is the normal state of a pinned app with no
        // windows. Bailing out here left such a button titleless once a window was opened.
        // An unrealized actor is shown right away instead of being animated.
        if (!this.label.realized) {
            animate = false;
        }

        const width = MAX_BUTTON_WIDTH * global.ui_scale;

        this.labelVisiblePref = true;
        if (this.label.text == null) {
            this.label.set_text('');
        }

        if (!animate) {
            this.label.show();
            this.label.width = width;
            return;
        }

        this.label.ease({
            width,
            duration: BUTTON_BOX_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (!this.label) return;
                this.label.show();
            }
        });
        return;
    }

    hideLabel() {
        if (!this.label) return;

        this.label.set_text('');
        this.labelVisiblePref = false;
        this.label.width = 1;
        this.label.hide();
    }

    onEnter() {
        if (this.state.panelEditMode || this.state.scrollActive) return false;

        this.actor.add_style_pseudo_class('hover');

        if (!this.hoverMenu) {
            this.initThumbnailMenu();
        }
        this.hoverMenu.onMenuEnter();
    }

    onLeave() {
        this.groupState.pressed = false;
        this._releasePressBounce();

        if (this.state.panelEditMode) return false;

        if (this.hoverMenu) this.hoverMenu.onMenuLeave();
        this.resetHoverStatus();
        this.checkFocusStyle();
    }

    _releasePressBounce(skipAnimation = false) {
        if (this.actor && !this.actor.is_finalized()) {
            this.actor.remove_style_class_name('fluent-pressed');
        }
        if (this.iconBox && !this.iconBox.is_finalized()) {
            this.iconBox.remove_all_transitions();
            if (skipAnimation) {
                this.iconBox.scale_x = 1.0;
                this.iconBox.scale_y = 1.0;
            } else if (this.iconBox.scale_x !== 1.0 || this.iconBox.scale_y !== 1.0) {
                this.iconBox.ease({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 140,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK
                });
            }
        }
    }

    checkFocusStyle() {
        if (this.actor.is_finalized()) return;

        const focused = this.groupState.metaWindows.some( metaWindow => getFocusState(metaWindow) );

        if (focused) {
            this.actor.add_style_pseudo_class('focus');
        }
        this.updateIndicator(false);
    }

    resetHoverStatus() {
        if (this.actor.is_finalized()) return;
        this.actor.remove_style_pseudo_class('hover');
    }

    setActiveStatus(state) {
        if (state && !this.actor.has_style_pseudo_class('active')) {
            this.actor.add_style_pseudo_class('active');
        } else {
            this.actor.remove_style_pseudo_class('active');
        }
    }

    averageProgress() {
        const {metaWindows} = this.groupState;
        let total = 0;
        let count = 0;
        metaWindows.forEach( metaWindow => {
            const {progress} = metaWindow;
            if (progress < 1) return;
            total += progress;
            count++;
        });
        return total / count;
    }

    allocateProgress(childBox = null, flags = 0) {
        if (!childBox) childBox = new Clutter.ActorBox();
        const card = this._cardBox;
        const barHeight = Math.round(3 * global.ui_scale);
        const cardWidth = Math.max(0, card.x2 - card.x1);
        childBox.y2 = card.y2;
        childBox.y1 = Math.max(card.y1, card.y2 - barHeight);
        if (St.Widget.get_default_direction() === St.TextDirection.RTL) {
            childBox.x1 = card.x1 + Math.max(cardWidth * ((100 - this.progress) / 100.0), 1.0);
            childBox.x2 = card.x2;
        } else {
            childBox.x1 = card.x1;
            childBox.x2 = card.x1 + Math.max(cardWidth * (this.progress / 100.0), 1.0);
        }
        allocateActor(this.progressOverlay, childBox, flags);
    }

    onProgressChange(metaWindow) {
        const progress = this.averageProgress();
        if (progress !== this.progress) {
            this.progress = progress;
            if (this.progress > 0) {
                if (!this.progressOverlay.visible) this.progressOverlay.show();
                this.allocateProgress();
            } else {
                this.progressOverlay.hide();
            }
        }
    }

    onFocusChange(hasFocus) {
        const {appId, metaWindows, lastFocused} = this.groupState;

        if (hasFocus === undefined) {
            hasFocus = this.workspaceState.lastFocusedApp === appId && getFocusState(lastFocused);
        }

        // If any of the windows associated with our app have focus,
        // we should set ourselves to active
        if (hasFocus) {
            this.workspaceState.trigger('updateFocusState', appId);
            this.actor.add_style_pseudo_class('focus');
            this.actor.remove_style_class_name('fluent-window-list-item-demands-attention');
            if (this.hoverMenu) {
                this.hoverMenu.appThumbnails.forEach( thumbnail => thumbnail.setThumbnailDemandsAttention(false) );
            }
            this._needsAttention = false;
        } else {
            this.actor.remove_style_pseudo_class('focus');
        }
        if (metaWindows.length > 0) {
            this.actor.add_style_pseudo_class('active');
        }
        this.resetHoverStatus();
        this.updateIndicator(true);
        if (lastFocused) this.handleButtonLabel(lastFocused, hasFocus, true);
    }

    onWindowDemandsAttention(metaWindow) {
        // Prevent apps from indicating attention when they are starting up.
        if (!this.groupState || !this.groupState.groupReady || this.groupState.willUnmount) {
            return;
        }
        
        this.groupState.metaWindows.forEach( window => {
            if (window === metaWindow && !getFocusState(window)) {
                // Even though this may not be the last focused window, we want it to be
                // the window that gets focused when a user responds to an alert.
                this.groupState.set({lastFocused: metaWindow});
                this.handleButtonLabel(metaWindow);
                this.getAttention();
                return true;
            }
        });
        return false;
    }

    onDragBegin() {
        // Keep the drag actor contained within the applet area
        let [x, y] = this.actor.get_transformed_position();
        if (this.state.isHorizontal) {
            this._draggable._overrideY = Math.round(y);
            this._draggable._overrideX = null;
        } else {
            this._draggable._overrideX = Math.round(x);
            this._draggable._overrideY = null;
        }

        if (this.rightClickMenu) this.rightClickMenu.close(false);
        if (this.hoverMenu) this.groupState.trigger('hoverMenuClose');
    }

    onDragCancelled() {
        this.state.trigger('moveLauncher', this);
    }

    handleDragOver(source, actor, x, y, time) {
        if (!this.state.settings.enableDragging
            || actor.name != "xdnd-proxy-actor"
            || this.state.panelEditMode) {
            return DND.DragMotionResult.CONTINUE;
        }
        const nWindows = this.groupState.metaWindows.length;
        if (nWindows > 0 && this.groupState.lastFocused) {
            if (nWindows === 1) {
                Main.activateWindow(this.groupState.lastFocused, global.get_current_time());
            } else {
                if (this.groupState.fileDrag) {
                    this.workspaceState.trigger('closeAllHoverMenus');
                }
                // Open the thumbnail menu and activate the window corresponding to the dragged over thumbnail.
                if (!this.hoverMenu) this.initThumbnailMenu();
                this.groupState.set({fileDrag: true});
                this.hoverMenu.open(true);
            }
        }
        return DND.DragMotionResult.CONTINUE;
    }

    getDragActor() {
        return this.groupState.app.create_icon_texture(this.state.trigger('getPanelHeight') / global.ui_scale);
    }

    // Returns the original actor that should align with the actor
    // we show as the item is being dragged.
    getDragActorSource() {
        return this.actor;
    }

    showOrderLabel(number) {
        const label = (number === 9) ? '0' : (number + 1).toString();
        this.showShortcutOverlay(label);
    }

    showShortcutOverlay(label) {
        if (!this.shortcutBadge || !this.shortcutBadgeLabel || this.actor.is_finalized()) return;
        this.shortcutBadgeLabel.text = String(label);
        const theme = this.state.themeInfo;
        if (theme) {
            this.shortcutBadge.style = `border-color: ${theme.pillAccentHex};`;
        }
        this.shortcutBadge.remove_all_transitions();
        if (!this.shortcutBadge.visible) {
            this.shortcutBadge.opacity = 0;
            this.shortcutBadge.show();
        }
        this.shortcutBadge.ease({
            opacity: 255,
            duration: 100,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD
        });
    }

    hideShortcutOverlay(immediate = false) {
        if (!this.shortcutBadge || this.actor.is_finalized() || !this.shortcutBadge.visible) return;
        this.shortcutBadge.remove_all_transitions();
        if (immediate) {
            this.shortcutBadge.opacity = 0;
            this.shortcutBadge.hide();
            return;
        }
        this.shortcutBadge.ease({
            opacity: 0,
            duration: 100,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (this.shortcutBadge && !this.shortcutBadge.is_finalized() && this.shortcutBadge.opacity === 0) {
                    this.shortcutBadge.hide();
                }
            }
        });
    }

    launchNewInstance(offload=false) {
        if (offload) {
            try {
                this.groupState.app.launch_offloaded(0, [], -1);
            } catch (e) {
                logError(e, "Could not launch app with dedicated gpu: ");
            }
        } else {
            this.groupState.app.open_new_window(-1);
        }

        this.animate();
    }

    onAppButtonRelease(actor, event) {
        if (!this.groupState.pressed) {
            return;
        }

        const button = event.get_button();
        const nWindows = this.groupState.metaWindows.length;

        const modifiers = Cinnamon.get_event_state(event);
        const ctrlPressed = (modifiers & Clutter.ModifierType.CONTROL_MASK);
        const shiftPressed = (modifiers & Clutter.ModifierType.SHIFT_MASK);

        const shouldStartInstance = (
            (button === 1 && ctrlPressed)
            || (button === 1 && shiftPressed)
            || (button === 1
                && this.groupState.isFavoriteApp
                && nWindows === 0
                && (this.state.settings.leftClickAction === 2 || nWindows < 1))
            || (button === 2
                && this.state.settings.middleClickAction === 2)
        );

        const shouldEndInstance = button === 2
            && this.state.settings.middleClickAction === 3
            && this.groupState.lastFocused
            && nWindows > 0;

        if (shouldStartInstance) {
            this._releasePressBounce(true);
            this.launchNewInstance();
            return;
        }

        this._releasePressBounce(false);

        if (shouldEndInstance) {
            this.groupState.lastFocused.delete(global.get_current_time());
            return;
        }

        const handleMinimizeToggle = (win) => {
            if (this.state.settings.onClickThumbs && nWindows > 1) {
                if (!this.hoverMenu) this.initThumbnailMenu();
                if (this.hoverMenu.isOpen) {
                    this.hoverMenu.close();
                } else {
                    this.hoverMenu.open();
                }
                if (this.state.lastOverlayPreview) {
                    this.hoverMenu.appThumbnails[0].destroyOverlayPreview();
                    this.hoverMenu.close(true);
                }
                return;
            }
            if (win.appears_focused) {
                win.minimize();
            } else {
                Main.activateWindow(win, global.get_current_time());
            }
        };

        if (button === 1) {
            if (this.state.settings.leftClickAction === 1) {
                return;
            }
            if (this.state.settings.leftClickAction === 3 && nWindows > 1) {
                let foundActive = false;
                for (let i = 0, len = nWindows; i < len; i++) {
                    if (
                        this.groupState.lastFocused &&
                        this.groupState.metaWindows[i] === this.groupState.lastFocused
                    ) {
                        if (this.groupState.metaWindows[i].appears_focused) {
                            this.state.trigger("cycleWindows", null, this.actor._delegate);
                        } else {
                            handleMinimizeToggle(this.groupState.metaWindows[i]);
                        }
                        foundActive = true;
                        break;
                    }
                }
                if (!foundActive) {
                    handleMinimizeToggle(this.groupState.metaWindows[0]);
                }
                return;
            }
            if (this.hoverMenu) this.hoverMenu.shouldOpen = false;
            if (this.rightClickMenu && this.rightClickMenu.isOpen) {
                this.rightClickMenu.toggle();
            }
            if (nWindows === 1) {
                handleMinimizeToggle(this.groupState.metaWindows[0]);
            } else {
                let actionTaken = false;
                for (let i = 0, len = nWindows; i < len; i++) {
                    if (this.groupState.lastFocused && this.groupState.metaWindows[i] === this.groupState.lastFocused) {
                        handleMinimizeToggle(this.groupState.metaWindows[i]);
                        actionTaken = true;
                        break;
                    }
                }
                if (!actionTaken) {
                    handleMinimizeToggle(this.groupState.metaWindows[0]);
                }
            }
        } else if (button === 3) {
            if (!this.rightClickMenu) this.initRightClickMenu();
            if (!this.rightClickMenu.isOpen) {
                this.workspaceState.trigger('closeAllRightClickMenus', () => {
                    this.workspaceState.trigger('closeAllHoverMenus', () => {
                        this.rightClickMenu.toggle();
                    });
                });
            } else {
                this.workspaceState.trigger('closeAllRightClickMenus', this.workspaceState.trigger('closeAllHoverMenus'));
            }
        }
        if (this.hoverMenu) this.hoverMenu.onButtonPress();
    }

    onAppButtonPress(actor, event) {
        const button = event.get_button();
        this.groupState.pressed = true;

        if (button === 1) {
            this.actor.add_style_class_name('fluent-pressed');
            if (this.state.settings.enablePressBounce !== false && this.iconBox) {
                this.iconBox.set_pivot_point(0.5, 0.5);
                this.iconBox.remove_all_transitions();
                this.iconBox.ease({
                    scale_x: 0.84,
                    scale_y: 0.84,
                    duration: 75,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD
                });
            }
        }

        if (button === 3) return true;

        return false;
    }

    onAppKeyPress() {
        if (this.groupState.isFavoriteApp && this.groupState.metaWindows.length === 0) {
            this.launchNewInstance();
        } else {
            if (this.appKeyTimeout) {
                clearTimeout(this.appKeyTimeout);
                this.appKeyTimeout = 0;
            }
            if (this.groupState.metaWindows.length > 1) {
                if (!this.hoverMenu) this.initThumbnailMenu();
                this.hoverMenu.open(true);
            } else {
                this.workspaceState.trigger('closeAllHoverMenus');
            }
            this.windowHandle();
            this.appKeyTimeout = setTimeout(() => {
                if (this.groupState.thumbnailMenuEntered) {
                    clearTimeout(this.appKeyTimeout);
                    this.appKeyTimeout = 0;
                    return;
                }
                if (this.hoverMenu) {
                    this.hoverMenu.close(true);
                }
                this.appKeyTimeout = 0;
            }, this.state.settings.showAppsOrderTimeout);
        }
    }

    windowHandle() {
        if (!this.groupState.lastFocused) {
            if (this.groupState.metaWindows.length > 0) {
                this.groupState.set({lastFocused: this.groupState.metaWindows[0]});
            } else {
                this.launchNewInstance();
                return;
            }
        }
        if (this.groupState.lastFocused.appears_focused) {
            if (this.groupState.metaWindows.length > 1) {
                let nextWindow = null;
                for (let i = 0, max = this.groupState.metaWindows.length - 1; i < max; i++) {
                    if (this.groupState.metaWindows[i] === this.groupState.lastFocused) {
                        nextWindow = this.groupState.metaWindows[i + 1];
                        break;
                    }
                }
                if (nextWindow === null) {
                    nextWindow = this.groupState.metaWindows[0];
                }
                Main.activateWindow(nextWindow, global.get_current_time());
            } else {
                this.groupState.lastFocused.minimize();
                this.actor.remove_style_pseudo_class('focus');
            }
        } else {
            if (this.groupState.lastFocused.minimized) {
                this.groupState.lastFocused.unminimize();
            }
            const ws = this.groupState.lastFocused.get_workspace().index();
            if (ws !== global.workspace_manager.get_active_workspace_index()) {
                global.workspace_manager.get_workspace_by_index(ws).activate(global.get_current_time());
            }
            Main.activateWindow(this.groupState.lastFocused, global.get_current_time());
            this.actor.add_style_pseudo_class('focus');
        }
    }

    windowAdded(metaWindow) {
        const {metaWindows, trigger, set} = this.groupState;
        const refWindow = metaWindows.indexOf(metaWindow);
        if (metaWindow && refWindow !== -1) {
            return;
        }
        if (metaWindow) {
            this.signals.connect(metaWindow, 'notify::title', (...args) => this.onWindowTitleChanged(...args));
            this.signals.connect(metaWindow, 'notify::appears-focused', (...args) => this.onFocusWindowChange(...args));
            this.signals.connect(metaWindow, 'notify::icon', (w) => this.setIcon(w));
            if (HAS_WINDOW_ICON_NAME) {
                this.signals.connect(metaWindow, 'notify::icon-name', (w) => this.setIcon(w));
            }

            if (metaWindow.progress !== undefined) {
                // Check if GWL is starting with pre-existing windows that have progress,
                // and defer to the next tick in case the actor isn't on the stage yet.
                if (metaWindow.progress > 0 || this.progress > 0) {
                    setTimeout(() => this.onProgressChange(), 0);
                } else {
                    this.progress = 0;
                }
                this.signals.connect(metaWindow, 'notify::progress', () => this.onProgressChange(metaWindow));
            }

            // Set the initial button label as not all windows will get updated via signals initially.
            if (this.state.settings.titleDisplay > 1) {
                this.onWindowTitleChanged(metaWindow);
            }
            if (refWindow === -1) {
                metaWindows.push(metaWindow);
                if (this.hoverMenu) trigger('addThumbnailToMenu', metaWindow);
            }

            // update icon using recent window for cases when the first window of an app doesn't have an icon. e.g: VirtualBox VM
            this.setIcon(metaWindow)

            this.calcWindowNumber();
            this.updateNotificationsBadge();
            this.onFocusChange();
        }
        set({
            metaWindows,
            lastFocused: metaWindow
        });
        this.handleFavorite();
    }

    windowRemoved(metaWorkspace, metaWindow, refWindow, cb) {
        if (refWindow === -1) return;

        this.signals.disconnect('notify::title', metaWindow);
        this.signals.disconnect('notify::appears-focused', metaWindow);
        this.signals.disconnect('notify::icon', metaWindow);
        if (HAS_WINDOW_ICON_NAME) {
            this.signals.disconnect('notify::icon-name', metaWindow);
        }
        this.signals.disconnect('notify::progress', metaWindow);

        this.groupState.metaWindows.splice(refWindow, 1);

        if (this.progressOverlay.visible) this.onProgressChange();

        if (this.groupState.metaWindows.length > 0 && !this.groupState.willUnmount) {
            this.onWindowTitleChanged(this.groupState.lastFocused);
            this.groupState.set({
                metaWindows: this.groupState.metaWindows,
                lastFocused: this.groupState.metaWindows[this.groupState.metaWindows.length - 1]
            }, true);
            if (this.hoverMenu) this.groupState.trigger('removeThumbnailFromMenu', metaWindow);
            this.calcWindowNumber();
        } else {
            // This is the last window, so this group needs to be destroyed. We'll call back windowRemoved
            // in workspace to put the final nail in the coffin.
            if (typeof cb === 'function') {
                if (this.hoverMenu && this.groupState.isFavoriteApp) {
                    this.groupState.trigger('removeThumbnailFromMenu', metaWindow);
                }
                cb(this.groupState.appId, this.groupState.isFavoriteApp);
            }
        }
    }

    onWindowTitleChanged(metaWindow, refresh) {
        if (this.groupState.willUnmount || !this.state.settings) {
            return;
        }

        const shouldHideLabel = this.state.settings.titleDisplay === TitleDisplay.None
            || !this.state.isHorizontal;

        if (shouldHideLabel) {
            this.setText('');
        }

        if (!refresh
            && (!metaWindow
                || !metaWindow.title
                || (this.groupState.metaWindows.length === 0 && this.groupState.isFavoriteApp)
                    || !this.state.isHorizontal)) {
            this.hideLabel();
            return;
        }

        if ((metaWindow.lastTitle && metaWindow.lastTitle === metaWindow.title)
            && !refresh
            && shouldHideLabel) {
            return;
        }
        metaWindow.lastTitle = metaWindow.title;

        if (this.hoverMenu) {
            const thumbnail = this.hoverMenu.appThumbnails.find(
                thumbnail => thumbnail.metaWindow === metaWindow
            );
            if (thumbnail) {
                thumbnail.labelContainer.child.set_text(metaWindow.title);
            }
        }

        this.groupState.set({
            appName: this.groupState.app.get_name()
        });

        this.handleButtonLabel(metaWindow);
    }

    onFocusWindowChange(metaWindow) {
        if (this.groupState.metaWindows.length === 0) return;

        const hasFocus = getFocusState(metaWindow);
        if (hasFocus && this.groupState.hasOwnProperty('lastFocused')) {
            this.workspaceState.set({lastFocusedApp: this.groupState.appId});
            this.groupState.set({lastFocused: metaWindow});
        }
        this.onFocusChange(hasFocus);

        if (this.state.settings.sortThumbs && this.hoverMenu) {
            this.hoverMenu.addThumbnail(metaWindow);
        }
    }

    handleButtonLabel(metaWindow, focus, animate = false) {
        if (this.state.settings.titleDisplay === TitleDisplay.None) {
            return;
        }

        if (!metaWindow || this.groupState.metaWindows.length === 0) {
            this.hideLabel();
        } else if (this.state.settings.titleDisplay === TitleDisplay.Title) {
            this.setText(metaWindow.title);
            this.showLabel(animate);
        } else if (this.state.settings.titleDisplay === TitleDisplay.App) {
            if (this.groupState.appName) {
                this.setText(this.groupState.appName);
                this.showLabel(animate);
            }
        } else if (this.state.settings.titleDisplay === TitleDisplay.Focused) {
            this.setText(metaWindow.title);
            if (focus === undefined) focus = getFocusState(metaWindow);
            if (focus
                && this.groupState.metaWindows.length > 0) {
                this.showLabel(animate);
            // If a skip-taskbar window is focused from this group, do nothing.
            // Show the last trackable window's label because the application is focused.
            } else {
                // Wayland clients that never set an app id have no wm_class.
                let focusWindow = global.display.focus_window;
                let wmClass = focusWindow ? focusWindow.wm_class : null;

                if (focusWindow && (!wmClass || this.groupState.appId.indexOf(wmClass.toLowerCase()) === -1))
                    this.hideLabel();
            }
        }
    }

    handleFavorite(changed) {
        if (this.actor.is_finalized()) return;

        if (changed) {
            setTimeout(() => this.workspaceState.trigger('updateAppGroupIndexes', this.groupState.appId), 0);
        }

        if (this.groupState.metaWindows.length === 0 && this.state.appletReady) {
            if (this.hoverMenu) this.hoverMenu.close();
            this.onLeave();
            return;
        }
        this.onWindowTitleChanged(this.groupState.lastFocused);
        this.onFocusChange();
        this.checkFocusStyle();
    }

    calcWindowNumber() {
        if (this.groupState.willUnmount) return;

        this.groupState.set({windowCount: this.groupState.metaWindows ? this.groupState.metaWindows.length : 0});
        this.updateStackedState();
        this.updateIndicator(true);
        
        if (this.groupState.windowCount > 1 && this.state.settings.enableWindowCountBadges) {
            this.windowsBadgeLabel.text = this.groupState.windowCount.toString();
            this.windowsBadge.show();
        } else {
            this.windowsBadge.hide();
        }
    }

    updateNotificationsBadge() {
        const nCount = Main.notificationDaemon.getNotificationCountForApp(this.groupState.app);

        if (nCount > 0 && this.state.settings.enableNotificationBadges) {
            this.notificationsBadgeLabel.text = nCount.toString();
            this.notificationsBadge.show();
        } else {
            this.notificationsBadge.hide();
        }
    }

    handleTitleDisplayChange() {
        this.groupState.metaWindows.forEach(
            win => this.onWindowTitleChanged(win, true)
        );
    }

    animate() {
        const effect = this.state.settings.launcherAnimationEffect;

        if (effect === 1) return;
        else if (effect === 2) {
            this.iconBox.set_z_rotation_from_gravity(0.0, Clutter.Gravity.CENTER);
            this.iconBox.ease({
                opacity: 70,
                duration: 200,
                mode: Clutter.AnimationMode.LINEAR,
                onStopped: () => {
                   this.iconBox.ease({
                        opacity: 255,
                        duration: 200,
                        mode: Clutter.AnimationMode.LINEAR,
                    });
                }
            });
        } else if (effect === 3) {
            this.iconBox.set_pivot_point(0.5, 0.5);
            this.iconBox.ease({
                scale_x: 0.8,
                scale_y: 0.8,
                duration: 175,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: () => {
                    this.iconBox.ease({
                        scale_x: 1.1,
                        scale_y: 1.1,
                        duration: 175,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        onStopped: () => {
                            this.iconBox.ease({
                                scale_x: 1.0,
                                scale_y: 1.0,
                                duration: 50,
                                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                            });
                        }
                    });
                }
            });
        }
    }

    destroy(skipRefCleanup) {
        if (this.stateConnectId) {
            this.state.disconnect(this.stateConnectId);
            this.stateConnectId = 0;
        }
        this.signals.disconnectAllSignals();
        this.groupState.set({willUnmount: true});

        if (this.flashTimer > 0) {
            Mainloop.source_remove(this.flashTimer);
            this.flashTimer = 0;
        }
        if (this.appKeyTimeout) {
            clearTimeout(this.appKeyTimeout);
            this.appKeyTimeout = 0;
        }

        if (this.rightClickMenu) {
            if (this.rightClickMenu.isOpen) {
                this.rightClickMenu.close();
            }
            this.rightClickMenu.destroy();
        }

        if (this.hoverMenu) {
            Main.layoutManager.untrackChrome(this.hoverMenu.actor);
            this.hoverMenu.destroy();
        }

        this.workspaceState.trigger('removeChild', this.actor);
        this.actor.destroy();

        if (!skipRefCleanup) {
            this.groupState.destroy();
            unref(this, RESERVE_KEYS);
        }
    }
}

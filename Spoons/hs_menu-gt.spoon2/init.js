// hs_menu-gt — hierarchical menus that are independent of the device displaying them.
//
// A menu is an array of button specifications. A session keeps track of which menu and
// submenu is displayed, resolves one page of buttons at a time, and passes the page to a
// presenter. The presenter draws the page on some device and reports presses to the
// session; the menu contains nothing specific to a device. This Spoon provides a screen
// presenter, which draws the menu in a canvas and shows a letter under each button. hs_streamdeckMenus-gt adds a presenter for Stream Deck hardware.
// Both display the same menu definition.
//
//     const menu = hs.spoons.load("hs_menu-gt")
//     menu.onScreenShow([
//         { label: "Emacs", app: "org.gnu.Emacs", key: "e" },
//         { label: "Clock", command: "time-show" }
//     ])
//
// A button's action is a command defined by hs_interactive-gt, named rather than written
// inline, so the same action is reachable from a menu, from a key and from the command
// chooser. `app:` and `url:` are shorthands the session resolves directly, and `fn:` runs
// a function directly, for an action not worth naming or without hs_interactive-gt.
//
// Button art is composed with hs.canvas and exported through imageFromCanvas(), which is
// synchronous and in process. A page is still assembled through promises, because an
// imageProvider may return one.

// MARK: - User-configurable settings

const config = {
    // Where a relative `icon` path is looked up.
    iconDir: hs.appinfo.configDir + "/icons",
    // Rendered tiles are kept here.
    cacheDir: hs.appinfo.configDir + "/.cache/menu-gt",
    // Edge of a button, in points. It is drawn at twice this many pixels, so 96 gives a
    // 192 pixel image, which a Stream Deck XL scales to its native 96 pixels.
    tileSize: 96,
    // A press held at least this long is a long press, and fires while still held.
    holdSeconds: 0.5,
    // Given to buttons that declare no `key`, home row first. Lower case only: a capital
    // letter is used only when a button declares it as its `key`.
    alphabet: "asdfghjklqwertyuiopzxcvbnm",
    // The browser a `url` button opens in, as a bundle ID. Null uses the system default.
    // A button overrides it with `urlBundle`.
    urlBundle: null,

    // Button art. The icon is drawn as a fraction of the tile: smaller when a label sits
    // beneath it, nearly the whole tile when it is alone.
    iconScale: 0.74,
    iconScaleAlone: 0.94,
    background: "#101014",
    labelColor: "#F0F0F0",
    // The size a label starts at. It shrinks, as far as labelSizeFloor, until it fits.
    labelSize: 15,
    labelSizeFloor: 9,
    // An option's title, drawn on a line of its own above the label. Null uses labelColor
    // and labelSize. A title too wide for its line is drawn smaller, as far as labelSizeFloor.
    titleColor: null,
    titleSize: null,
    // A font's PostScript name, not its display name — "Helvetica-Bold", not "Helvetica
    // Bold". Null draws in the system font. Used for a button's label and for the
    // presenter's letters alike.
    font: "Helvetica",
    // Template images, such as SF Symbols, are black on transparent and would be
    // invisible. They are recoloured to this.
    symbolColor: "#FFFFFF",

    // How see-through the menu is on screen, from 0 for invisible to 1 for solid. It
    // reaches the whole of it: the panel behind the buttons, and each button entire —
    // background, icon and label together — so that the whole menu is dimmed by the same
    // amount, rather than solid buttons being left on a translucent panel.
    //
    // It is applied when the menu is displayed, not when a button is drawn, so the cached
    // tiles are the same whatever it is set to, and a Stream Deck — which has no
    // transparency to give — is unaffected.
    alpha: 0.8,

    // The on-screen presenter.
    screen: {
        tile: 96,
        spacing: 12,
        padding: 18,
        background: "#1C1C1EF5",
        letterSize: 18,
        letterColor: "#FFD479",
        level: "floating",
        // How long to wait before drawing the window. The letters are bound as soon as the
        // page is presented, so a letter pressed within this time acts, and the window is
        // never drawn: someone who knows the menu does not see it. Zero draws at once.
        showDelay: 0.5,
        // Keys that close the menu. Only these keys are bound, so a list without "escape"
        // leaves Escape free and does not close the menu with it.
        cancelKeys: ["escape"],
        // Returns to the parent menu.
        backKeys: ["delete"],
        // The grid the buttons are laid out in. Given the number of buttons, returns the
        // number of columns; the rows follow. A wide, shallow grid suits a screen.
        columnsFor: (count) => Math.min(count, Math.max(4, Math.ceil(Math.sqrt(count * 1.6))))
    }
}

// MARK: - Paths

function pathExpand(path) {
    const absolute = hs.fs.pathToAbsolute(path)
    return absolute ? absolute : path
}

// A relative icon name is resolved against config.iconDir.
function iconPathResolve(name) {
    if (name.startsWith("/") || name.startsWith("~")) return pathExpand(name)
    return pathExpand(config.iconDir + "/" + name)
}

// djb2. A button's key holds its label and colours as well as its icon, so it needs
// reducing to something a filename can hold, while still telling two buttons apart.
function keyHash(key) {
    let hash = 5381
    for (let i = 0; i < key.length; i++) {
        hash = ((hash * 33) ^ key.charCodeAt(i)) >>> 0
    }
    return hash.toString(36)
}

// The readable part is there to make the cache directory legible; the hash is what
// distinguishes one tile from another.
function tileFilename(key) {
    const readable = key.replace(/[^A-Za-z0-9]/g, "_").slice(0, 32)
    return config.cacheDir + "/tile_" + readable + "_" + keyHash(key) + ".png"
}

// MARK: - Images
//
// Every button is drawn as one square image, composed with hs.canvas and exported with
// imageFromCanvas(). Drawing is synchronous and in process. A button's image is still
// returned as a promise, because a button that draws itself may return one.

const tileCache = new Map()

/**
 * Resolve a button's icon specification to an image, without drawing it.
 *
 * Accepts an HSImage, `symbol:name` for an SF Symbol, `bundle:com.example.app` for an
 * application icon, or a path — absolute, `~`-relative, or relative to `config.iconDir`.
 *
 * @param {string|object} spec The icon specification.
 * @returns {object} An HSImage, or null when the icon cannot be loaded.
 */
function iconImage(spec) {
    if (!spec) return null
    if (typeof spec !== "string") return spec

    if (spec.startsWith("symbol:")) return HSImage.fromSymbol(spec.slice(7))
    if (spec.startsWith("bundle:")) return HSImage.fromAppBundle(spec.slice(7))
    return HSImage.fromPath(iconPathResolve(spec))
}

// Canvas colours are {red, green, blue, alpha} components in 0..1, so the hex strings the
// settings are written in are converted here. Eight digits carry the alpha.
function canvasColor(value, fallback) {
    const text = String(value || fallback || "#000000").replace("#", "")
    const hex = text.length === 3 ? text.split("").map((c) => c + c).join("") : text
    const component = (at) => parseInt(hex.slice(at, at + 2), 16) / 255
    return {
        red: component(0),
        green: component(2),
        blue: component(4),
        alpha: hex.length >= 8 ? component(6) : 1
    }
}

/** The overall transparency, as a multiplier. Out-of-range or unset values mean solid. */
function alphaFactor() {
    const value = Number(config.alpha)
    if (!isFinite(value)) return 1
    return Math.max(0, Math.min(1, value))
}

// A canvas draws an image at whatever resolution the image already holds, so a symbol
// left at its natural size — a fraction of a button — arrives soft however large the
// frame it is given. Everything is rasterised at twice the tile edge instead.
//
// The longer side is what reaches that size: forcing both would distort anything that is
// not square, and an SF Symbol rarely is. `imageScaling` fits the result to its frame
// afterwards without stretching it.
function sizedForTile(image) {
    const box = config.tileSize * 2
    const current = image.size
    const width = (current && current.w) || box
    const height = (current && current.h) || box
    const scale = box / Math.max(width, height)

    const copy = image.duplicate()
    copy.size = new HSSize(Math.max(1, Math.round(width * scale)),
                           Math.max(1, Math.round(height * scale)))
    return copy
}

/**
 * Recolour a template image — an SF Symbol is black on transparent, and invisible as it
 * stands against a dark tile.
 *
 * The symbol establishes the alpha and a filled rectangle composited with `sourceIn`
 * paints through it. This needs a canvas of its own: a composite rule applies against
 * everything already drawn in the same canvas, so doing it in the tile would clip the
 * colour to the tile's background rather than to the symbol.
 *
 * @param {object} image The template image.
 * @param {string} hex The colour to paint it.
 * @returns {object} A recoloured HSImage, or the original if the canvas cannot render.
 */
function tintedImage(image, hex) {
    const source = sizedForTile(image)
    // The canvas takes the symbol's own proportions, so the recoloured copy comes back
    // without transparent margins around it and the tile can fit it on its own terms.
    const size = source.size
    const box = { w: (size && size.w) || config.tileSize * 2, h: (size && size.h) || config.tileSize * 2 }

    const canvas = hs.canvas.create({ x: 0, y: 0, w: box.w, h: box.h })
    canvas.appendElements([
        {
            type: "image",
            image: source,
            frame: { x: 0, y: 0, w: box.w, h: box.h },
            imageScaling: "scaleProportionally",
            imageAlignment: "center"
        },
        {
            type: "rectangle",
            action: "fill",
            fillColor: canvasColor(hex),
            frame: { x: 0, y: 0, w: box.w, h: box.h },
            compositeRule: "sourceIn"
        }
    ])
    const tinted = canvas.imageFromCanvas()
    canvas.destroy()
    return tinted || image
}

/** The number of words in a text, separated by spaces or line breaks. */
function wordCount(text) {
    return String(text).split(/\s+/).filter(Boolean).length
}

/**
 * Break a label into lines that fit a width, measuring as it goes.
 *
 * `minimumTextSize` reports what a string would need in the font a text element is already
 * carrying, so the wrapping is done against the font actually being drawn rather than
 * against a character count. A single word too long for the line is left alone, for
 * `textLineBreak` to truncate.
 *
 * A line break in the label is kept: each line of the label is wrapped on its own, so that a
 * label such as "Output\nSpeakers" keeps "Output" on a line of its own.
 *
 * @param {object} canvas The canvas holding the element.
 * @param {number} index The text element's index, whose font attributes are measured with.
 * @param {string} text The label.
 * @param {number} maxWidth The width to fit, in points.
 * @param {number} maxLines How many lines to allow.
 * @returns {Array} The lines.
 */
function wrapToWidth(canvas, index, text, maxWidth, maxLines) {
    const lines = []

    for (const written of String(text).split("\n")) {
        const words = written.split(/\s+/).filter(Boolean)
        let line = ""
        for (const word of words) {
            const candidate = line ? line + " " + word : word
            const measured = canvas.minimumTextSize(index, candidate)
            if (!line || (measured.w || 0) <= maxWidth) {
                line = candidate
                continue
            }
            lines.push(line)
            if (lines.length >= maxLines) return lines
            line = word
        }
        if (line) lines.push(line)
        if (lines.length >= maxLines) return lines
    }
    return lines
}

/**
 * Lay a label into a box: wrapped to fit, and shrunk until it does.
 *
 * The text element is already on the canvas, so its size is changed in place and measured
 * again. Text scales linearly, but wrapping does not — a smaller font may fit more words
 * on a line — so the two are settled together, a step at a time, down to a floor that
 * stays readable.
 *
 * @param {object} canvas The canvas holding the element.
 * @param {number} index The text element's index.
 * @param {string} text The label.
 * @param {object} box `{w, h}` the label has to fit inside.
 * @param {number} maxLines How many lines to allow.
 * @param {number} [startSize] The size to start at. Defaults to config.labelSize.
 * @returns {object} `{text, fontSize, height}` — the text with its line breaks in place.
 */
function labelFit(canvas, index, text, box, maxLines, startSize) {
    let fontSize = startSize || config.labelSize

    for (;;) {
        canvas.setElementAttribute(index, "textSize", fontSize)
        // On a single line there is nothing to wrap to: breaking at a word boundary would
        // throw the rest of the label away. It is shrunk to fit instead, and if it still
        // does not fit at the floor, `textLineBreak` truncates what is drawn.
        const lines = maxLines === 1
            ? [String(text)]
            : wrapToWidth(canvas, index, text, box.w, maxLines)
        const laid = lines.join("\n")
        const measured = canvas.minimumTextSize(index, laid)

        // Wrapping stops at maxLines, and drops the words that did not fit by then; a label
        // that lost words does not fit, so the font is made smaller instead.
        const complete = maxLines === 1 || wordCount(laid) === wordCount(text)
        const fits = complete && (measured.w || 0) <= box.w && (measured.h || 0) <= box.h
        if (fits || fontSize <= config.labelSizeFloor) {
            return { text: laid, fontSize: fontSize, height: measured.h || fontSize }
        }
        fontSize -= 1
    }
}

/**
 * Draw one button.
 *
 * Composed and exported in process through hs.canvas, at twice the tile edge — the export
 * renders at the backing scale, so a 96 point tile arrives as a 192 pixel image.
 *
 * The label is laid out by the canvas rather than by arithmetic here: it is one text
 * element, centred by `textAlignment`, wrapped and shrunk against `minimumTextSize`, and
 * truncated by `textLineBreak` if it still will not fit.
 *
 * A title, on a tile without an icon, is a second text element on one line above the label.
 * Each is fitted on its own, the title to the width and the label to the room left beneath it,
 * and the two are centred together.
 *
 * @param {object} spec `{background, image, tint, label, labelColor, title, titleColor,
 *        titleSize}`. `image` is an HSImage and `tint` a colour to recolour it to, for a
 *        template image such as an SF Symbol. Any may be omitted; a button with neither icon
 *        nor label is a plain coloured square. `title` is drawn only without `image`.
 * @returns {object} An HSImage, or null when the canvas cannot render.
 */
function tileImage(spec) {
    const size = config.tileSize
    const hasLabel = spec.label !== undefined && spec.label !== null && spec.label !== ""
    const hasTitle = !spec.image && spec.title !== undefined && spec.title !== null && spec.title !== ""
    const elements = [{
        type: "rectangle",
        action: "fill",
        fillColor: canvasColor(spec.background, config.background),
        frame: { x: 0, y: 0, w: size, h: size }
    }]

    if (spec.image) {
        // With a label beneath it the icon sits high and leaves room for the text; alone
        // it fills the tile. The frame is a box to fit within, not a shape to fill:
        // `imageScaling` keeps the icon's proportions inside it.
        const box = size * (hasLabel ? config.iconScale : config.iconScaleAlone)
        elements.push({
            type: "image",
            image: spec.tint ? tintedImage(spec.image, spec.tint) : sizedForTile(spec.image),
            frame: {
                x: (size - box) / 2,
                y: hasLabel ? size * 0.02 : (size - box) / 2,
                w: box,
                h: box
            },
            imageScaling: "scaleProportionally",
            imageAlignment: "center"
        })
    }

    // A label beneath an icon gets the strip below it and one line; a label on its own gets
    // the tile and up to three.
    const inset = 3
    const band = spec.image
        ? { x: inset, y: size * 0.02 + size * config.iconScale, w: size - inset * 2, h: size - (size * 0.02 + size * config.iconScale) - 2 }
        : { x: inset, y: inset, w: size - inset * 2, h: size - inset * 2 }
    const maxLines = spec.image ? 1 : 3

    const labelIndex = elements.length
    if (hasLabel) {
        elements.push({
            type: "text",
            text: spec.label,
            textSize: config.labelSize,
            textFont: config.font || undefined,
            textColor: canvasColor(spec.labelColor, config.labelColor),
            textAlignment: "center",
            // One line truncates with an ellipsis; three wrap, having already been broken
            // to fit, and clip only if something has gone wrong.
            textLineBreak: maxLines === 1 ? "truncateTail" : "wordWrap",
            frame: band
        })
    }

    const titleIndex = elements.length
    const titleSize = spec.titleSize || config.titleSize || config.labelSize
    if (hasTitle) {
        elements.push({
            type: "text",
            text: spec.title,
            textSize: titleSize,
            textFont: config.font || undefined,
            textColor: canvasColor(spec.titleColor || config.titleColor, spec.labelColor || config.labelColor),
            textAlignment: "center",
            textLineBreak: "truncateTail",
            frame: band
        })
    }

    const canvas = hs.canvas.create({ x: 0, y: 0, w: size, h: size })
    canvas.appendElements(elements)

    // The title is fitted first, to one line; the label then gets the room left beneath it.
    const gap = 2
    const title = hasTitle ? labelFit(canvas, titleIndex, spec.title, band, 1, titleSize) : null
    const labelBand = title
        ? { x: band.x, y: band.y + title.height + gap, w: band.w, h: band.h - title.height - gap }
        : band

    // Measured now that the element exists: minimumTextSize reads the font from it.
    const laid = hasLabel ? labelFit(canvas, labelIndex, spec.label, labelBand, maxLines) : null
    if (laid) {
        canvas.setElementAttribute(labelIndex, "text", laid.text)
        canvas.setElementAttribute(labelIndex, "textSize", laid.fontSize)
    }

    if (spec.image) {
        // Sits on the bottom edge beneath an icon.
        if (laid) {
            canvas.setElementAttribute(labelIndex, "frame",
                { x: band.x, y: Math.max(band.y, size - 2 - laid.height), w: band.w, h: laid.height })
        }
    } else {
        // Without an icon, the title and the label are centred in the tile together.
        const total = (title ? title.height : 0) + (title && laid ? gap : 0) + (laid ? laid.height : 0)
        let y = Math.max(band.y, band.y + (band.h - total) / 2)
        if (title) {
            canvas.setElementAttribute(titleIndex, "textSize", title.fontSize)
            canvas.setElementAttribute(titleIndex, "frame", { x: band.x, y: y, w: band.w, h: title.height })
            y += title.height + gap
        }
        if (laid) {
            canvas.setElementAttribute(labelIndex, "frame", { x: band.x, y: y, w: band.w, h: laid.height })
        }
    }

    const image = canvas.imageFromCanvas()
    canvas.destroy()

    if (!image) console.error("[hs_menu-gt] canvas produced no image for a button")
    return image
}

/**
 * The image for a button, drawn once and cached.
 *
 * @param {object} button A resolved button.
 * @returns {Promise} Resolves to an HSImage, or to null if it could not be drawn.
 */
function buttonImage(button, options) {
    if (button.image) return Promise.resolve(button.image)

    // A button that draws itself is never cached on disk: its picture is expected to
    // differ from one moment to the next, and a tile per minute would fill the cache.
    if (button.imageProvider) return dynamicImage(button, options)

    const iconSpec = button.icon || (button.app ? "bundle:" + button.app : null)

    // An icon given as an HSImage has nothing to identify it by: as text it is only its size,
    // such as "<HSImage: 150x148>", so two images of one size would share a saved picture.
    // Such an option is drawn each time and not saved.
    if (iconSpec && typeof iconSpec !== "string") return buttonDraw(button, iconSpec)

    const parts = [
        iconSpec || "",
        button.hideLabel ? "" : (button.label || ""),
        button.background || "",
        button.labelColor || ""
    ]
    // Added only when set, so that the options without one keep the names they were saved
    // under.
    if (button.symbolColor) parts.push(button.symbolColor)
    if (button.title) parts.push("title:" + button.title, button.titleColor || "", button.titleSize || "")
    const key = parts.join("|")

    if (tileCache.has(key)) return tileCache.get(key)

    // A finished tile is kept on disk. Drawing one costs a few milliseconds and loading it
    // rather less, and without this every reload redraws every button.
    const file = tileFilename(key)
    if (hs.fs.exists(file)) {
        const stored = HSImage.fromPath(file)
        if (stored) {
            const ready = Promise.resolve(stored)
            tileCache.set(key, ready)
            return ready
        }
    }

    // A failure is not remembered, in memory or on disk. The distinction matters: a button
    // whose icon could not be loaded still draws — as its label, or as a question mark —
    // and that tile is a perfectly valid image. Saving it would make one bad render
    // permanent, and the button would never show its icon again however often the menu was
    // reopened, because the cached tile would be returned before anything tried to draw it.
    const promise = buttonRender(button, iconSpec).then(({ image, complete }) => {
        if (!image) {
            tileCache.delete(key)
            return image
        }
        if (!complete) {
            tileCache.delete(key)
            return image
        }
        // Created here rather than when the Spoon loads, so that a cacheDir set in the
        // configuration is the one used.
        hs.fs.mkdir(config.cacheDir)
        if (!image.saveToFile(file)) {
            console.error(`[hs_menu-gt] could not write tile cache file ${file}`)
        }
        return image
    })

    tileCache.set(key, promise)
    return promise
}

/**
 * The image for a button that draws itself.
 *
 * `imageProvider(context)` may return any of:
 *
 * - an `HSImage`, used as it stands,
 * - a string, drawn as the button's label,
 * - an object of button fields — `label`, `background`, `labelColor`, `icon` — merged
 *   over the button and drawn as any other button is, which is the usual case,
 * - a promise of any of those.
 *
 * @param {object} button The button.
 * @param {object} [options] `{context}`, passed to the provider.
 * @returns {Promise} Resolves to an HSImage, or to null.
 */
function dynamicImage(button, options) {
    const context = (options && options.context) || {}

    let produced
    try {
        produced = button.imageProvider(context)
    } catch (e) {
        console.error(`[hs_menu-gt] imageProvider for ${button.label || "a button"} failed: ${e.message}`)
        return Promise.resolve(null)
    }

    return producedResolve(produced, button)
}

function producedResolve(value, button) {
    if (value === undefined || value === null) return Promise.resolve(null)

    if (typeof value.then === "function") {
        return value.then((resolved) => producedResolve(resolved, button))
    }

    if (typeof value === "string") {
        return Promise.resolve(tileImage(Object.assign(titleFields(button), {
            label: value,
            background: button.background,
            labelColor: button.labelColor
        })))
    }

    // An HSImage. Identified by behaviour rather than by type name, so a caller can hand
    // back anything image-shaped.
    if (typeof value.duplicate === "function") return Promise.resolve(value)

    // Button fields. Drawn through the ordinary path, so an icon, a label and a
    // background all work, but without the disk cache that buttonImage would apply.
    const spec = Object.assign({}, button, value)
    delete spec.imageProvider
    const iconSpec = spec.icon || (spec.app ? "bundle:" + spec.app : null)
    return buttonDraw(spec, iconSpec)
}

/** A button's title and its style, for tileImage(). */
function titleFields(button) {
    return { title: button.title, titleColor: button.titleColor, titleSize: button.titleSize }
}

/**
 * Draw a button, and say whether it was drawn as asked.
 *
 * `complete` is false when the button wanted an icon and did not get one. The picture is
 * still returned and still displayed — a label reads better than a blank square — but it
 * is not what the button asked for, and the caller uses this to keep it out of the disk
 * cache so a later draw can try the icon again.
 *
 * @returns {Promise} Resolves to `{image, complete}`.
 */
function buttonRender(button, iconSpec) {
    const label = button.hideLabel ? null : button.label
    const hasLabel = label !== undefined && label !== null && label !== ""

    // With no icon the button is drawn as its label alone, as in Hammerspoon 1. Asking for
    // no icon and getting none is a complete drawing, not a failed one.
    if (!iconSpec) {
        return Promise.resolve({
            image: tileImage(Object.assign(titleFields(button), {
                background: button.background,
                label: label,
                labelColor: button.labelColor
            })),
            complete: true
        })
    }

    const image = iconImage(iconSpec)
    if (!image) {
        console.error(`[hs_menu-gt] icon not found: ${iconSpec}`)
        return Promise.resolve({
            image: tileImage(Object.assign(titleFields(button), {
                background: button.background,
                label: hasLabel ? label : "?",
                labelColor: button.labelColor
            })),
            complete: false
        })
    }

    // An SF Symbol is a template image: black on transparent, and invisible as it stands,
    // so it is recoloured before being drawn.
    const isSymbol = typeof iconSpec === "string" && iconSpec.startsWith("symbol:")
    const tint = isSymbol ? (button.symbolColor || config.symbolColor) : null

    // Nothing to compose: the icon is the whole button. This is the common case, and it is
    // how the Hammerspoon 1 configuration's icon buttons were drawn.
    if (!hasLabel && !isSymbol && !button.background) {
        const copy = image.duplicate()
        copy.size = new HSSize(config.tileSize, config.tileSize)
        return Promise.resolve({ image: copy, complete: true })
    }

    const drawn = tileImage({
        background: button.background,
        image: image,
        tint: tint,
        label: label,
        labelColor: button.labelColor
    })
    return Promise.resolve({ image: drawn, complete: drawn !== null })
}

/** Draw a button, for callers that only want the picture. */
function buttonDraw(button, iconSpec) {
    return buttonRender(button, iconSpec).then(({ image }) => image)
}

/** Discard the button images held in memory. The tiles on disk are kept. */
function imageCacheClear() {
    tileCache.clear()
    return module.exports
}

/**
 * Delete every cached tile, encoded icon and intermediate file from disk, and empty the
 * caches in memory. Call after changing the drawing settings, which the cache keys do not
 * describe: a tile drawn under the previous settings would otherwise be reused.
 *
 * @returns {number} How many files were deleted.
 */
function diskCacheClear() {
    imageCacheClear()

    let deleted = 0
    const entries = hs.fs.list(config.cacheDir) || []
    for (const entry of entries) {
        const path = entry.indexOf("/") === -1 ? config.cacheDir + "/" + entry : entry
        if (hs.fs.deletePath(path)) deleted += 1
    }
    return deleted
}

// MARK: - Buttons and letters

/**
 * Assign each button the letter that selects it on screen.
 *
 * A button's declared `key` is honoured; the rest are given unused letters from
 * `config.alphabet` in order. A menu larger than the alphabet leaves the remainder
 * without a letter, reachable on a Stream Deck but not from the keyboard.
 *
 * @param {object[]} buttons Resolved buttons.
 * @returns {string[]} One letter per button, positionally, or null where none is left.
 */
function lettersAssign(buttons) {
    // Case matters, so `a` and `A` are two letters, and a declared key keeps the case it
    // was written in.
    const taken = new Set()
    for (const button of buttons) {
        if (button.key) taken.add(String(button.key))
    }

    // The pool is lower case throughout: a capital letter is used only when a button
    // declares it, and is never given out here, so a button's letter does not change case as
    // the menu around it grows.
    const pool = Array.from(config.alphabet).filter((c) => !taken.has(c))
    let next = 0

    return buttons.map((button) => {
        if (button.key) return String(button.key)
        return next < pool.length ? pool[next++] : null
    })
}

/**
 * A menu is an array of buttons, or a function returning one, so that a menu of running
 * applications or open windows is computed when it is opened rather than when it is
 * defined.
 *
 * It may also be an object, which is how a menu sets something for all its buttons rather
 * than for any one of them:
 *
 *     { keepOpen: false, buttons: [ ... ] }
 *
 * `buttons` holds the menu, and may itself be a function. Everything alongside it is a
 * default for the buttons in it — see `menuDefaults`.
 */
function menuButtons(menu) {
    if (menu && !Array.isArray(menu) && typeof menu === "object") return menu.buttons
    return menu
}

/**
 * A menu's own settings: whatever it carries besides its buttons.
 *
 * @param {object|Array|function} menu The menu.
 * @returns {object} The settings, or an empty object for a menu that is a plain array.
 */
function menuDefaults(menu) {
    if (menu && !Array.isArray(menu) && typeof menu === "object") return menu
    return {}
}

function buttonsResolve(menu, context) {
    const source = menuButtons(menu)
    const value = typeof source === "function" ? source(context) : source
    return Array.isArray(value) ? value.filter(Boolean) : []
}

// MARK: - Actions

function interactive() {
    return hs.spoons["hs_interactive-gt"]
}

function commandRun(name, args) {
    const spoon = interactive()
    if (!spoon) {
        console.error(`[hs_menu-gt] hs_interactive-gt is not loaded; cannot run ${name}`)
        return
    }
    // callInteractively rather than call, so a command whose arguments the menu does not
    // supply reads them from the snapshot taken at the press — the focused window is
    // still the user's at that moment.
    spoon.callInteractively(name, { args: args || [] })
}

/**
 * Open a URL.
 *
 * @param {string} target The URL.
 * @param {string} [bundleID] The browser to open it in. Defaults to the system handler.
 */
function urlOpen(target, bundleID) {
    if (bundleID) hs.urlevent.openURLWithBundle(target, bundleID)
    // openURL, which hs.urlevent has had since it was added. urlOpen, called here before, never
    // existed, so every address without a browser named failed (found by the tests on 2026-11-23).
    else hs.urlevent.openURL(target)
}

/**
 * Bring an application forward, starting it if it is not running.
 *
 * @param {string} bundleID The application's bundle ID.
 * @param {boolean} [hideIfActive] Hide it instead when it is already frontmost.
 */
function appActivate(bundleID, hideIfActive) {
    const app = hs.application.matchingBundleID(bundleID)

    if (hideIfActive && app && app.isActive) {
        app.hide()
        return
    }

    // setFrontmost() when it is running: it raises only the application's main window,
    // leaving its other windows where they are. launchOrFocus would bring all of them
    // forward, and is what starts the application when it is not running.
    if (app) app.setFrontmost(false)
    else hs.application.launchOrFocus(bundleID)
}

// MARK: - Sessions
//
// A session holds one presenter's position in one menu: which menu is displayed, which menus
// were opened to reach it, and what a press on each button does. Each presenter owns a session, so opening a
// submenu on the Stream Deck does not move the on-screen menu, and the two can display
// different parts of the same menu at once.

/**
 * Open a menu on a presenter.
 *
 * @param {object[]|function} menu The root menu.
 * @param {object} presenter The presenter that displays it.
 * @param {object} [options] `{name}`, the root menu's title.
 * @returns {object} The session.
 */
function sessionOpen(menu, presenter, options) {
    const settings = options || {}
    const stack = [{ menu: menu, name: settings.name || "Menu" }]

    let page = []
    let letters = []
    let closed = false
    // Incremented by every render. Images belong to the render that asked for them, and a
    // render that has been superseded must neither paint nor go on encoding: a menu can
    // take seconds to draw the first time, which is long enough to navigate away from it.
    let generation = 0

    const holdTimers = new Map()
    const heldFired = new Set()

    // One per button that refreshes itself, and the last state each reported.
    const updateTimers = new Set()
    let lastStates = new Map()

    const session = {}

    function context() {
        return { session: session, presenter: presenter, depth: stack.length - 1 }
    }

    /** Whether there is a parent menu to return to. */
    session.canPop = () => stack.length > 1

    /** The buttons currently displayed, in presentation order. */
    session.buttons = () => page

    /** The letter that selects each displayed button, positionally. */
    session.letters = () => letters

    /** The title of the menu currently displayed. */
    session.title = () => stack[stack.length - 1].name

    // A button's state is compared as text, so that an object or an array from a
    // stateProvider is compared by value rather than by identity.
    function stateOf(button, index) {
        if (!button.stateProvider) return undefined
        try {
            return JSON.stringify(button.stateProvider())
        } catch (e) {
            console.error(`[hs_menu-gt] stateProvider for ${button.label || index} failed: ${e.message}`)
            return undefined
        }
    }

    function updateTimersStop() {
        for (const timer of updateTimers) timer.stop()
        updateTimers.clear()
    }

    // Refresh one self-drawing button, if what it depends on has changed.
    function update(index, isCurrent) {
        const button = page[index]
        if (!button || !isCurrent()) return

        if (button.stateProvider) {
            const state = stateOf(button, index)
            if (state === lastStates.get(index)) return
            lastStates.set(index, state)
        }

        buttonImage(button, {
            isCurrent: isCurrent,
            context: { session: session, index: index, state: lastStates.get(index) }
        }).then((image) => {
            if (!isCurrent() || !image || !presenter.setImage) return
            presenter.setImage(index, image)
        })
    }

    // Only a presenter that can change what it displays can refresh a button. One that
    // cannot has its self-drawing buttons drawn once, when the menu opens.
    function updateTimersStart(isCurrent) {
        if (!presenter.progressive) return

        page.forEach((button, index) => {
            if (!button.imageProvider || !button.updateInterval) return

            const timer = hs.timer.doEvery(button.updateInterval, () => {
                if (!isCurrent()) {
                    timer.stop()
                    updateTimers.delete(timer)
                    return
                }
                update(index, isCurrent)
            })
            updateTimers.add(timer)
        })
    }

    // Resolve the current menu, pass it to the presenter, then add the images as they
    // are drawn. A presenter that cannot change its content after it is displayed sets
    // `progressive` false and is given the page only once every image has resolved.
    function render() {
        if (closed) return

        generation += 1
        const thisGeneration = generation
        const isCurrent = () => !closed && thisGeneration === generation

        updateTimersStop()
        lastStates = new Map()

        page = buttonsResolve(stack[stack.length - 1].menu, context())
        letters = lettersAssign(page)

        const images = page.map((button, index) => {
            // Seeded here so the first tick after the menu opens does not redraw a button
            // whose state has not changed since.
            const state = stateOf(button, index)
            if (state !== undefined) lastStates.set(index, state)

            return buttonImage(button, {
                isCurrent: isCurrent,
                context: { session: session, index: index, state: state }
            })
        })

        updateTimersStart(isCurrent)

        if (presenter.progressive) {
            presenter.present(session, page)
            images.forEach((promise, index) => {
                promise.then((image) => {
                    if (!isCurrent() || !image || !presenter.setImage) return
                    presenter.setImage(index, image)
                })
            })
            return
        }

        Promise.all(images).then((resolved) => {
            if (!isCurrent()) return
            resolved.forEach((image, index) => { page[index].image = image })
            presenter.present(session, page)
        })
    }

    /** Display a submenu, keeping the current menu on the stack. */
    session.push = (button) => {
        stack.push({ menu: button.children, name: button.label || "Menu" })
        holdsCancel()
        render()
        return session
    }

    /** Return to the parent menu. Does nothing at the root. */
    session.pop = () => {
        if (!session.canPop()) return session
        stack.pop()
        holdsCancel()
        render()
        return session
    }

    /** The menus open right now, outermost first. Pass to `restore` to come back here. */
    session.path = () => stack.map((entry) => ({ ...entry }))

    /**
     * Open at a path taken from `path()`, so a menu can be reopened where it was left.
     *
     * The path's root must be the menu this session was opened with. One belonging to
     * another menu is ignored rather than grafted onto an unrelated stack.
     */
    session.restore = (path) => {
        if (!Array.isArray(path) || !path.length) return session
        if (path[0].menu !== stack[0].menu) return session

        stack.length = 0
        for (const entry of path) stack.push({ ...entry })
        holdsCancel()
        render()
        return session
    }

    /** Return to the root menu. */
    session.popToRoot = () => {
        if (!session.canPop()) return session
        stack.length = 1
        holdsCancel()
        render()
        return session
    }

    /** Redraw the current menu, re-resolving a menu computed by a function. */
    session.refresh = () => {
        render()
        return session
    }

    /** Close the menu and release the presenter. */
    session.close = () => {
        if (closed) return session
        closed = true
        keyPresenters.delete(presenter)
        holdsCancel()
        updateTimersStop()
        if (presenter.close) presenter.close()
        return session
    }

    /** Refresh one self-drawing button now, without waiting for its interval. */
    session.update = (index) => {
        const thisGeneration = generation
        update(index, () => !closed && thisGeneration === generation)
        return session
    }

    session.isClosed = () => closed

    // MARK: Press recognition
    //
    // Both presenters report a press as a button going down and later coming up: the
    // Stream Deck through onButton, the screen through a hotkey bound with both a
    // press and a release handler. A hold fires as soon as the threshold elapses, while
    // the button is still down, which is how the Hammerspoon 1 Spoon behaved. macOS does
    // not deliver key auto-repeat to hs.hotkey, so a repeated press event cannot occur.

    function holdsCancel() {
        for (const timer of holdTimers.values()) timer.stop()
        holdTimers.clear()
        heldFired.clear()
    }

    /** Report that a button was pressed. `index` is positional within the current page. */
    session.down = (index) => {
        if (closed || !page[index]) return session
        heldFired.delete(index)

        const button = page[index]
        // Only a button with something to do on a hold needs the timer.
        if (!hasLongAction(button)) return session

        holdTimers.set(index, hs.timer.doAfter(config.holdSeconds, () => {
            holdTimers.delete(index)
            heldFired.add(index)
            act(index, "long")
        }))
        return session
    }

    /** Report that a button was released. */
    session.up = (index) => {
        if (closed || !page[index]) return session

        const timer = holdTimers.get(index)
        if (timer) {
            timer.stop()
            holdTimers.delete(index)
        }
        // The long action already ran while the button was held.
        if (heldFired.has(index)) {
            heldFired.delete(index)
            return session
        }
        act(index, "short")
        return session
    }

    /** Run a button's action without a press, as `index` within the current page. */
    session.activate = (index, kind) => {
        act(index, kind || "short")
        return session
    }

    /**
     * Whether a button has something to do on a hold, as `index` within the current page.
     *
     * A presenter offering a second way to run that action calls this, so that what counts
     * as having one is decided in a single place.
     */
    session.hasAlt = (index) => Boolean(page[index]) && hasLongAction(page[index])

    function hasLongAction(button) {
        return Boolean(button.altCommand || button.altFn || button.app)
    }

    function act(index, kind) {
        const button = page[index]
        if (!button || closed) return

        const long = kind === "long"

        // A submenu opens on a short press; a hold on it is left for an action.
        if (!long && button.children) {
            session.push(button)
            return
        }
        if (button.back) {
            session.pop()
            return
        }

        const command = long ? button.altCommand : button.command
        const args = long ? button.altArgs : button.args
        const fn = long ? button.altFn : button.fn

        let acted = false
        try {
            if (fn) {
                fn(context(), button)
                acted = true
            } else if (command) {
                commandRun(command, args)
                acted = true
            } else if (button.app) {
                // A hold hides an application that is already frontmost, so one button
                // both reveals and dismisses it.
                appActivate(button.app, long)
                acted = true
            } else if (button.url) {
                urlOpen(button.url, button.urlBundle || config.urlBundle)
                acted = true
            }
        } catch (e) {
            console.error(`[hs_menu-gt] ${button.label || "button"} failed: ${e.message}`)
        }

        if (!acted) return
        finish(button)
    }

    // After a press, two things are decided, and only the second depends on the device.
    //
    // `navigate` decides which menu is displayed next, which applies to every presenter,
    // because every one has a menu stack. `keepOpen` decides whether the menu remains
    // displayed, which applies only to a presenter that can hide: a Stream Deck always
    // displays something, so there is nothing for it to keep open or close.
    function finish(button) {
        // Taken before navigating: a button's `keepOpen` may fall back to the menu it
        // belongs to, and by the time keepOpen is checked the stack has changed.
        const menu = stack[stack.length - 1].menu

        const where = navigationFor(button)
        if (where === "parent" && session.canPop()) session.pop()
        else if (where === "root" && session.canPop()) session.popToRoot()

        if (presenter.canHide && !staysOpen(button, menu)) session.close()
    }

    /** Where the press leaves the stack: "stay", "parent" or "root". */
    function navigationFor(button) {
        return button.navigate || "parent"
    }

    /**
     * Whether a presenter that can hide should stay displayed.
     *
     * A button's own `keepOpen` decides when it has one. Only a button without one takes the
     * menu's `keepOpen`, so a menu's default never overrides a button's own setting.
     */
    function staysOpen(button, menu) {
        if (button.keepOpen !== undefined) return Boolean(button.keepOpen)

        // A button with a submenu stays open whatever the menu around it defaults to.
        // A short press on one never reaches here, because it descends into the submenu
        // instead; a hold does reach here, since a hold on a submenu runs its action, and
        // that should not close the menu either.
        if (button.children) return true

        const fallback = menuDefaults(menu).keepOpen
        if (fallback !== undefined) return Boolean(fallback)
        return false
    }

    // A presenter that uses the keyboard gives up its keys while hs_interactive-gt has a
    // prompt open. One that opens during a prompt is told before it is first presented, so
    // that it never binds the keys the prompt is using: a menu opened from the M-x chooser,
    // by a command that shows one, does this.
    if (typeof presenter.keysSuspend === "function") {
        keyPresenters.add(presenter)
        promptsWatch()
        if (promptIsOpen()) presenter.keysSuspend()
    }

    render()
    return session
}

// MARK: - The screen presenter
//
// One canvas displays the menu for as long as it is open: navigating replaces its elements
// and moves its frame, and button images are drawn into it as they are ready. The menu is
// used from the keyboard: each button has a letter, bound only while the menu is displayed.
//
// The keys and the window are separate: the letters are bound from the moment a page is
// presented, and the window is drawn `config.screen.showDelay` seconds later. A press
// before then navigates or closes, which cancels the pending draw, so the menu is only
// displayed when it is needed as a reminder of what the letters are.

/**
 * The screen the user is on: the one holding the focused window.
 *
 * Asked of the focused window directly, as hs_time-gt does it, rather than through
 * `hs.screen.main()`. The two agree in practice — `main()` is `NSScreen.main`, the screen
 * holding the window with keyboard focus, and it was observed tracking the focused window
 * correctly even while Hammerspoon had a window of its own on screen. It is used only as
 * the fallback, because the focused window is what this function is about, and `main()` is
 * documented in terms of AppKit's key window rather than the system's focused window.
 *
 * Neither is `hs.screen.primary()`, which is the display carrying the menu bar — what
 * System Settings calls the Main Display, confusingly enough.
 *
 * @returns {object} An HSScreen, or null if there are no screens.
 */
function currentScreen() {
    const focused = hs.window.focusedWindow()
    if (focused && focused.screen) return focused.screen
    return hs.screen.main() || hs.screen.primary()
}

/**
 * A frame of the given size, centred on a screen. A canvas is placed in screen coordinates,
 * as hs.screen is, with y = 0 at the top of the primary display.
 *
 * @param {object} target The screen to centre on.
 * @param {number} width The window's width.
 * @param {number} height The window's height.
 * @returns {object} An `{x, y, w, h}` frame in screen coordinates.
 */
function centredOnScreen(target, width, height) {
    if (!target) return { x: 0, y: 0, w: width, h: height }

    const area = target.fullFrame
    return {
        x: area.x + (area.w - width) / 2,
        y: area.y + (area.h - height) / 2,
        w: width,
        h: height
    }
}

/**
 * Where each button and its letter go on a page of `count` buttons.
 *
 * Each cell is the tile with its letter beneath it. A last row that is not full is
 * centred, as a row in a stack would be.
 *
 * @param {number} count The number of buttons.
 * @returns {object} `{width, height, tiles, letters}`: the panel's size, and a frame per
 *          button for its tile and for its letter, in the canvas's own coordinates.
 */
function screenLayout(count) {
    const s = config.screen
    const columns = Math.max(1, s.columnsFor(count))
    const rows = Math.ceil(count / columns)
    const letterHeight = s.letterSize + 4
    const cellHeight = s.tile + 2 + letterHeight
    const width = columns * s.tile + (columns - 1) * s.spacing + s.padding * 2
    const height = rows * cellHeight + (rows - 1) * s.spacing + s.padding * 2

    const cells = Array.from({ length: count }, (_, index) => {
        const row = Math.floor(index / columns)
        const inRow = Math.min(columns, count - row * columns)
        const rowWidth = inRow * s.tile + (inRow - 1) * s.spacing
        const x = (width - rowWidth) / 2 + (index % columns) * (s.tile + s.spacing)
        const y = s.padding + row * (cellHeight + s.spacing)
        return {
            tile: { x: x, y: y, w: s.tile, h: s.tile },
            letter: { x: x, y: y + s.tile + 2, w: s.tile, h: letterHeight }
        }
    })

    return {
        width: width,
        height: height,
        tiles: cells.map((cell) => cell.tile),
        letters: cells.map((cell) => cell.letter)
    }
}

/** A colour for the canvas with `config.alpha` folded into its own alpha. */
function screenColor(value, fallback) {
    const color = canvasColor(value, fallback)
    return Object.assign({}, color, { alpha: color.alpha * alphaFactor() })
}

// The symbols typed with shift on a US or Canadian English keyboard, and the key each is on. An
// option whose `key` is one of them is bound on screen as shift and that key.
const SHIFTED_SYMBOLS = {
    "~": "`", "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8",
    "(": "9", ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'",
    "<": ",", ">": ".", "?": "/"
}

// The canvas holds the panel first, then two elements per button: its tile and its letter.
const tileElement = (index) => 1 + index * 2

/**
 * The element that draws one button's tile: its image, or a placeholder until there is one.
 *
 * `config.alpha` reaches the tile here and the panel through its colour, so the menu is
 * see-through as one piece. The letters stay solid, to be read.
 */
function screenTile(frame, image) {
    if (image) {
        return {
            type: "image",
            image: image,
            frame: frame,
            imageScaling: "scaleProportionally",
            imageAlignment: "center",
            imageAlpha: alphaFactor()
        }
    }
    return {
        type: "rectangle",
        action: "fill",
        fillColor: screenColor(config.background),
        roundedRectRadii: { xRadius: 8, yRadius: 8 },
        frame: frame
    }
}

function screenPresenter() {
    let canvas = null
    let hotkeys = []
    // Binds the current page's keys. Set by present(), called again after a prompt. Also
    // says whether a page is displayed, since `canvas` is null while the first draw is
    // pending.
    let keysTake = null
    // The pending first draw.
    let showTimer = null
    // Whether a prompt has the keyboard. Held across pages: a menu redraws itself while a
    // chooser is up — a self-drawing button on its timer is enough — and the new page must
    // not take back the keys the prompt is using.
    let suspended = false
    // The screen the menu was raised on, held for as long as it is displayed, so that a
    // submenu opens on the same screen as the menu it came from: by then the focused
    // window may be the menu's own, or nothing at all.
    let screen = null
    // The page's images so far, by button. setImage() can arrive before the first draw.
    let images = []
    // Where the page's tiles go, for setImage(). Null until the page is drawn.
    let layout = null

    function keysRelease() {
        for (const hotkey of hotkeys) {
            if (hotkey) hotkey.destroy()
        }
        hotkeys = []
    }

    function timerStop() {
        if (!showTimer) return
        showTimer.stop()
        showTimer = null
    }

    function bind(mods, key, down, up) {
        const hotkey = hs.hotkey.bind(mods, key, down, up)
        if (hotkey) hotkeys.push(hotkey)
        else console.error(`[hs_menu-gt] could not bind ${key} for the on-screen menu`)
    }

    // Draws the page into the canvas, creating it the first time. Later pages reuse it:
    // its frame changes with the grid, and its elements are replaced.
    function draw(letters) {
        const s = config.screen
        layout = screenLayout(images.length)

        if (!screen) screen = currentScreen()
        const frame = centredOnScreen(screen, layout.width, layout.height)

        const elements = [{
            type: "rectangle",
            action: "fill",
            fillColor: screenColor(s.background, config.background),
            frame: { x: 0, y: 0, w: layout.width, h: layout.height }
        }]
        images.forEach((image, index) => {
            elements.push(screenTile(layout.tiles[index], image))
            elements.push({
                type: "text",
                text: letters[index] ? letters[index] : " ",
                textFont: config.font || undefined,
                textSize: s.letterSize,
                textColor: canvasColor(s.letterColor),
                textAlignment: "center",
                frame: layout.letters[index]
            })
        })

        if (canvas) {
            canvas.setFrame(frame)
            canvas.replaceElements(elements)
            return
        }
        canvas = hs.canvas.create(frame)
            .level(s.level)
            // Driven from the keyboard; clicks go to whatever is beneath.
            .ignoreMouseEvents(true)
        canvas.appendElements(elements)
        canvas.show()
    }

    return {
        // The canvas is changed in place: images are painted as they arrive, and
        // self-drawing buttons refresh.
        progressive: true,

        // This presenter can hide, so a button's `keepOpen` applies to it.
        canHide: true,

        present: function (session, buttons) {
            keysRelease()
            timerStop()

            const s = config.screen
            const letters = session.letters()
            images = buttons.map((button) => button.image || null)
            layout = null

            // A letter is bound with both handlers, so a hold is distinguishable from a
            // tap exactly as it is on the Stream Deck.
            //
            // Case matters: `a` and `A` are two buttons, pressed without and with shift.
            // Ctrl runs a button's hold action, so ctrl-a and ctrl-shift-a act on those same
            // two buttons. Ctrl is bound only where there is a hold action, so that the key
            // combination stays available to other applications otherwise.
            //
            // Kept as a function so the keys can be given up while a prompt is on screen
            // and taken again afterwards, from the page that is still displayed.
            keysTake = () => {
                letters.forEach((letter, index) => {
                    if (!letter) return
                    // A symbol typed with shift, such as "+", is bound as shift and the key
                    // it is on, "=": hs.hotkey has no key named "+".
                    const unshifted = SHIFTED_SYMBOLS[letter]
                    const modifiers = unshifted || letter !== letter.toLowerCase() ? ["shift"] : []
                    const key = unshifted || letter.toLowerCase()

                    bind(modifiers, key, () => session.down(index), () => session.up(index))
                    if (session.hasAlt(index)) {
                        bind(["ctrl", ...modifiers], key, () => session.activate(index, "long"), null)
                    }
                })
                for (const key of s.cancelKeys) bind([], key, () => session.close(), null)
                for (const key of s.backKeys) {
                    bind([], key, () => { if (session.canPop()) session.pop() }, null)
                }
            }
            // Bound before the window is drawn, so the letters work during the delay.
            if (!suspended) keysTake()

            // Once the menu is on screen, a new page replaces the old one at once: hiding
            // it for the delay would only make it flicker. Before then, each page waits
            // the delay afresh, and a press before the timer fires navigates or closes,
            // which stops the timer: that page is then never drawn.
            const delay = Number(s.showDelay) || 0
            if (canvas || delay <= 0) {
                draw(letters)
            } else {
                showTimer = hs.timer.doAfter(delay, () => {
                    showTimer = null
                    draw(letters)
                })
            }
        },

        setImage: function (index, image) {
            if (index < 0 || index >= images.length) return
            images[index] = image
            if (canvas && layout) canvas.assignElement(screenTile(layout.tiles[index], image), tileElement(index))
        },

        // A chooser or a text prompt has the keyboard focus, but a hotkey receives a key
        // press before it does: the menu would act on the arrow keys meant for the chooser.
        // So the menu stays drawn, as a reminder of where you are, but its keys are released
        // until the prompt is closed.
        keysSuspend: function () {
            suspended = true
            keysRelease()
        },

        // `keysTake` rather than `canvas`: a page whose first draw is still pending is
        // displayed in every sense that matters here, and must take its keys back.
        keysResume: function () {
            suspended = false
            if (keysTake && !hotkeys.length) keysTake()
        },

        close: function () {
            keysRelease()
            timerStop()
            keysTake = null
            suspended = false
            // Released with the menu, so the next one is raised on whichever screen is
            // current then rather than on the one this menu was opened on.
            screen = null
            images = []
            layout = null
            if (canvas) {
                canvas.destroy()
                canvas = null
            }
        }
    }
}

// MARK: - Public API

let screenSession = null
// Where the on-screen menu was when it was last hidden, so it reopens there.
let screenPath = null
// The presenters of open sessions that use the keyboard, told when a prompt opens and closes.
// A session adds its presenter when it opens and removes it when it closes.
const keyPresenters = new Set()
// Undoes the subscription to hs_interactive-gt's prompts. Null when not subscribed.
let unwatchPrompts = null

/**
 * Display a menu on screen, driven by the keyboard.
 *
 * Calling this while a menu is displayed replaces it.
 *
 * @param {object[]|function} menu The root menu.
 * @param {object} [options] `{name}`, the menu's title.
 * @returns {object} The session displaying it.
 */
function onScreenShow(menu, options) {
    onScreenHide()
    screenSession = sessionOpen(menu, screenPresenter(), options)

    // Reopen where the menu was last left. A Stream Deck keeps its place because being
    // displayed is its whole state; the on-screen menu was starting over at the root only
    // because hiding it destroyed the session. Dismissing to do something else and pressing
    // the key again now comes back to the same submenu. A path belonging to another root
    // menu is refused by restore(), so showing a different menu starts at its own root.
    if (screenPath) screenSession.restore(screenPath)
    return screenSession
}

/** Hide the on-screen menu, if one is displayed. */
function onScreenHide() {
    if (screenSession) {
        // Read before closing: the position outlives the session that held it.
        screenPath = screenSession.path()
        screenSession.close()
        screenSession = null
    }
    return module.exports
}

/**
 * Make every presenter that uses the keyboard give up its keys while hs_interactive-gt has a
 * prompt on screen, and take them again when it goes away. See the on-screen presenter's
 * keysSuspend for why.
 *
 * Subscribed by the first session with such a presenter rather than at start(), since
 * hs_interactive-gt loads this Spoon and is not finished being set up when start() runs.
 */
function promptsWatch() {
    if (unwatchPrompts) return

    const spoon = interactive()
    if (!spoon || !spoon.promptChangeOn) return

    unwatchPrompts = spoon.promptChangeOn((open) => {
        for (const presenter of keyPresenters) {
            try {
                if (open) presenter.keysSuspend()
                else if (typeof presenter.keysResume === "function") presenter.keysResume()
            } catch (e) {
                console.error(`[hs_menu-gt] a presenter's ${open ? "keysSuspend" : "keysResume"} failed: ${e.message}`)
            }
        }
    })
}

/** Whether hs_interactive-gt has a prompt on screen. */
function promptIsOpen() {
    const spoon = interactive()
    return Boolean(spoon && spoon.promptIsOpen && spoon.promptIsOpen())
}

/** Forget where the on-screen menu was, so the next one opens at its root. */
function onScreenPositionReset() {
    screenPath = null
    return module.exports
}

/** Whether a menu is displayed on screen. */
function onScreenIsShown() {
    return Boolean(screenSession) && !screenSession.isClosed()
}

/** Hide the on-screen menu if it is displayed, and show `menu` otherwise. */
function onScreenToggle(menu, options) {
    if (onScreenIsShown()) return onScreenHide()
    return onScreenShow(menu, options)
}

function start() {
    return module.exports
}

function stop() {
    onScreenHide()
    if (unwatchPrompts) {
        unwatchPrompts()
        unwatchPrompts = null
    }
    return module.exports
}

module.exports = {
    config,
    // Displaying menus.
    onScreenShow,
    onScreenHide,
    onScreenToggle,
    onScreenPositionReset,
    onScreenIsShown,
    // For other presenters, such as hs_streamdeckMenus-gt.
    sessionOpen,
    buttonImage,
    // The caches of drawn buttons.
    imageCacheClear,
    diskCacheClear,
    start,
    stop
}

// hs.spoons.use()'s config option copies each of its properties onto this Spoon's object, as the
// Hammerspoon 2 Spoons guide describes. The settings live in config, so each one is also a
// property of the object that reads and writes config: both hs.spoons.use(name, { config: {...} })
// and spoon.config.name = value then set it. No setting has the name of an exported function.
for (const name of Object.keys(config)) {
    Object.defineProperty(module.exports, name, {
        get: () => config[name],
        set: (value) => { config[name] = value },
        enumerable: true,
        configurable: true
    })
}

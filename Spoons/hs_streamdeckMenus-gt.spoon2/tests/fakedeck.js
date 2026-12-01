// A fake Stream Deck, and a fake hs.streamdeck and hs.power for the copy under test.
//
// tests/spoon.js installs them before the copy starts, so that the copy sees only the decks a test
// connects, and never the user's: the user's own hs_streamdeckMenus-gt keeps the real device. Each fake
// deck records what it is told to show, and a test presses and releases its keys.

const state = { decks: [], listeners: { connected: [], disconnected: [] }, power: new Map(), originals: null }

/** A deck with `keyCount` keys, as hs.streamdeck would hand it to the Spoon. */
function deckMake(serialNumber, keyCount = 15) {
    const deck = {
        serialNumber,
        keyCount,
        keyRows: keyCount === 15 ? 3 : 2,
        keyColumns: keyCount === 15 ? 5 : Math.ceil(keyCount / 2),
        deckType: `Fake Stream Deck (${keyCount} keys)`,
        // What each key last received: { kind: "image" } or { kind: "color", hex }.
        keys: new Map(),
        brightness: null,
        brightnessLog: [],
        resets: 0,
        buttonListener: null,
        reset() { this.resets += 1; this.keys.clear(); return this },
        onButton(fn) { this.buttonListener = fn; return this },
        setButtonImage(key, image) { this.keys.set(key, { kind: "image", image }); return this },
        setButtonColor(key, color) { this.keys.set(key, { kind: "color", color }); return this },
        setBrightness(value) { this.brightness = value; this.brightnessLog.push(value); return this },
        /** Puts a key down and lets it up, as a finger would; `holdSeconds` between them. */
        async press(key, holdSeconds = 0.05) {
            this.buttonListener(this, key, true)
            await new Promise((r) => hs.timer.doAfter(holdSeconds, r))
            this.buttonListener(this, key, false)
            await new Promise((r) => hs.timer.doAfter(0.1, r))
        }
    }
    return deck
}

/** Connects a deck, as plugging it in would, and returns it. */
function connect(deck) {
    state.decks.push(deck)
    for (const fn of state.listeners.connected) fn(deck)
    return deck
}

/** Disconnects a deck, as unplugging it would. */
function disconnect(deck) {
    state.decks = state.decks.filter((d) => d !== deck)
    for (const fn of state.listeners.disconnected) fn(deck)
}

/** Emits an hs.power event, such as "screensDidLock", to the copy's listeners. */
function powerEmit(event) {
    for (const fn of state.power.get(event) || []) fn()
}

function install() {
    if (state.originals) return
    state.decks = []
    state.listeners = { connected: [], disconnected: [] }
    state.power = new Map()
    state.originals = {
        all: hs.streamdeck.all, on: hs.streamdeck.on, off: hs.streamdeck.off,
        powerOn: hs.power.on, powerOff: hs.power.off
    }
    hs.streamdeck.all = () => state.decks.slice()
    hs.streamdeck.on = (event, fn) => { state.listeners[event].push(fn) }
    hs.streamdeck.off = (event, fn) => { state.listeners[event] = state.listeners[event].filter((f) => f !== fn) }
    hs.power.on = (event, fn) => { state.power.set(event, (state.power.get(event) || []).concat([fn])) }
    hs.power.off = (event, fn) => { state.power.set(event, (state.power.get(event) || []).filter((f) => f !== fn)) }
}

function uninstall() {
    const o = state.originals
    if (!o) return
    hs.streamdeck.all = o.all
    hs.streamdeck.on = o.on
    hs.streamdeck.off = o.off
    hs.power.on = o.powerOn
    hs.power.off = o.powerOff
    state.originals = null
}

module.exports = { state, deckMake, connect, disconnect, powerEmit, install, uninstall }

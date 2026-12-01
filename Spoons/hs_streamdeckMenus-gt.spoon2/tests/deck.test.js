// Tests of the deck, as the readme describes it: the layout of a menu on the keys, the Back, Off
// and More keys, presses, holds, waking, the idle timer, brightness, the screen lock, the choice of
// menu, and start() and stop().
//
// They run on fake decks (tests/fakedeck.js): the copy under test never sees the user's real one.

const fake = require("./fakedeck.js")

let serials = 0

// Connects a fake deck with `keyCount` keys showing `menu`, and disconnects it when the test ends.
async function deckWith(t, menu, keyCount = 15) {
    serials += 1
    const serial = `TEST${Date.now()}${serials}`
    t.spoon.menuSet(serial, menu, "Root")
    t.cleanup(() => { t.spoon.menuSet(serial, null) })
    const deck = fake.connect(fake.deckMake(serial, keyCount))
    t.cleanup(() => fake.disconnect(deck))
    await t.wait(0.3)
    return { deck, record: () => t.spoon.deckGet(serial) }
}

// Sets t.spoon.config[name] to value until the test ends.
function setting(t, name, value) {
    const config = t.spoon.config
    const original = config[name]
    config[name] = value
    t.cleanup(() => { config[name] = original; t.spoon.settingsApply() })
}

// What each key holds, as "button 0", "back", "toggle", "page" or "-", from key 1 to the last.
const layoutOf = (record) => record.layout.slice(1).map((slot) =>
    slot ? (slot.kind === "button" ? `button ${slot.index}` : slot.kind) : "-")

// A menu of `n` buttons, each counting its presses in `calls`.
function counted(n, calls = {}) {
    return Array.from({ length: n }, (_, i) => ({ label: `B${i}`, fn: () => { calls[i] = (calls[i] || 0) + 1 } }))
}

module.exports = [
    {
        name: "a menu fills the keys from the first, with filler after it and Off on the last key",
        run: async (t) => {
            const { record } = await deckWith(t, counted(3))
            const layout = layoutOf(record())
            t.assert.equal(layout.length, 15, "keys")
            t.assert.equal(layout.slice(0, 3).join(", "), "button 0, button 1, button 2", "the menu's buttons")
            t.assert.ok(layout.slice(3, 14).every((k) => k === "-"), `the filler: ${layout.slice(3, 14).join(", ")}`)
            t.assert.equal(layout[14], "toggle", "the last key")
        }
    },
    {
        name: "a press acts when the key is released, on what the key held when it went down",
        run: async (t) => {
            const calls = {}
            const { deck } = await deckWith(t, counted(3, calls))
            deck.buttonListener(deck, 2, true)
            await t.wait(0.1)
            t.assert.equal(calls[1] || 0, 0, "runs while the key is down")
            deck.buttonListener(deck, 2, false)
            await t.wait(0.2)
            t.assert.equal(calls[1] || 0, 1, "runs after the key is released")
        }
    },
    {
        name: "a key held for longer than hs_menu-gt's holdSeconds runs the button's long action instead",
        run: async (t) => {
            let short = 0, long = 0
            const { deck } = await deckWith(t, [{ label: "Both", fn: () => { short += 1 }, altFn: () => { long += 1 } }])
            const hold = hs.spoons["hs_menu-gt"].config.holdSeconds
            await deck.press(1, hold + 0.3)
            t.assert.equal(`${short} ${long}`, "0 1", "short and long runs after a hold")
            await deck.press(1, 0.05)
            t.assert.equal(`${short} ${long}`, "1 1", "short and long runs after a tap")
        }
    },
    {
        name: "a submenu puts Back on the first key, and Back returns to the parent menu",
        run: async (t) => {
            const { deck, record } = await deckWith(t, [{ label: "Sub", children: counted(2) }, ...counted(2)])
            await deck.press(1)
            t.assert.equal(layoutOf(record()).slice(0, 3).join(", "), "back, button 0, button 1", "the submenu")
            await deck.press(1)
            t.assert.equal(layoutOf(record()).slice(0, 3).join(", "), "button 0, button 1, button 2", "after Back")
        }
    },
    {
        name: "a menu with more buttons than keys is shown a page at a time, and More turns the page and wraps",
        run: async (t) => {
            const { deck, record } = await deckWith(t, counted(20))
            // 15 keys: 13 buttons, More on key 14 and Off on key 15.
            let layout = layoutOf(record())
            t.assert.equal(layout[0], "button 0", "first page, key 1")
            t.assert.equal(layout[12], "button 12", "first page, key 13")
            t.assert.equal(layout[13], "page", "key 14")
            await deck.press(14)
            layout = layoutOf(record())
            t.assert.equal(layout[0], "button 13", "second page, key 1")
            t.assert.equal(layout[6], "button 19", "second page, last button")
            t.assert.equal(layout[7], "-", "second page, filler after the last button")
            await deck.press(14)
            t.assert.equal(layoutOf(record())[0], "button 0", "after the last page")
        }
    },
    {
        name: "Off darkens the deck, and the next press wakes it without running the key's button",
        run: async (t) => {
            const calls = {}
            const { deck, record } = await deckWith(t, counted(3, calls))
            await deck.press(15)
            t.assert.equal(deck.brightness, 0, "the brightness after Off")
            t.assert.equal(record().on, false, "on after Off")
            await deck.press(1)
            t.assert.equal(record().on, true, "on after a press")
            t.assert.ok(deck.brightness > 0, `the brightness after waking: ${deck.brightness}`)
            t.assert.equal(calls[0] || 0, 0, "the button under the waking press ran")
        }
    },
    {
        name: "the deck darkens after autoOffSeconds with no press",
        timeout: 15,
        run: async (t) => {
            setting(t, "autoOffSeconds", 1)
            const { deck, record } = await deckWith(t, counted(2))
            t.assert.equal(record().on, true, "on when attached")
            await t.wait(1.5)
            t.assert.equal(record().on, false, "on after 1.5 s")
            t.assert.equal(deck.brightness, 0, "the brightness")
        }
    },
    {
        name: "the brightness follows the time of day: brightnessDay between the day hours, brightnessNight outside them",
        run: async (t) => {
            const { deck } = await deckWith(t, counted(2))
            setting(t, "brightnessDay", 70)
            setting(t, "brightnessNight", 10)
            setting(t, "dayStartHour", 0)
            setting(t, "dayEndHour", 24)
            t.spoon.settingsApply()
            t.assert.equal(deck.brightness, 70, "every hour is day")
            t.spoon.config.dayEndHour = 0
            t.spoon.settingsApply()
            t.assert.equal(deck.brightness, 10, "no hour is day")
        }
    },
    {
        name: "locking the screen darkens the deck and unlocking restores it, but not a deck switched off by hand",
        run: async (t) => {
            const { deck, record } = await deckWith(t, counted(2))
            fake.powerEmit("screensDidLock")
            t.assert.equal(record().on, false, "on while locked")
            fake.powerEmit("screensDidUnlock")
            t.assert.equal(record().on, true, "on after unlocking")
            await deck.press(15)
            fake.powerEmit("screensDidLock")
            fake.powerEmit("screensDidUnlock")
            t.assert.equal(record().on, false, "a deck switched off by hand, after locking and unlocking")
        }
    },
    {
        name: "a deck shows its own menu by serial number, otherwise the menu for its size, otherwise the default",
        run: async (t) => {
            t.cleanup(() => { t.spoon.menuSet("small", null); t.spoon.defaultMenuSet(null) })
            t.spoon.menuSet("small", counted(1), "Small")
            t.spoon.defaultMenuSet(counted(4), "Default")
            const small = fake.connect(fake.deckMake(`SMALL${Date.now()}`, 6))
            t.cleanup(() => fake.disconnect(small))
            const large = fake.connect(fake.deckMake(`LARGE${Date.now()}`, 15))
            t.cleanup(() => fake.disconnect(large))
            await t.wait(0.3)
            const buttons = (deck) => layoutOf(t.spoon.deckGet(deck.serialNumber)).filter((k) => k.startsWith("button")).length
            t.assert.equal(buttons(small), 1, "the small deck shows the menu for small decks")
            t.assert.equal(buttons(large), 4, "the large deck, with no menu of its own or for its size, shows the default")
            const { record } = await deckWith(t, counted(2))
            t.assert.equal(layoutOf(record()).filter((k) => k.startsWith("button")).length, 2, "a deck with a menu for its serial number")
        }
    },
    {
        name: "unplugging a deck releases it, stop() resets and releases every deck, and start() attaches the decks present",
        run: async (t) => {
            const { deck } = await deckWith(t, counted(2))
            const other = fake.connect(fake.deckMake(`OTHER${Date.now()}`, 15))
            await t.wait(0.3)
            t.assert.ok(t.spoon.deckGet(other.serialNumber), "the second deck is attached")
            fake.disconnect(other)
            t.assert.equal(t.spoon.deckGet(other.serialNumber), null, "after unplugging")
            const resets = deck.resets
            t.spoon.stop()
            t.assert.equal(t.spoon.decksGet().length, 0, "decks after stop()")
            t.assert.equal(deck.resets, resets + 1, "resets of the deck by stop()")
            t.spoon.start()
            await t.wait(0.3)
            t.assert.ok(t.spoon.deckGet(deck.serialNumber), "the deck after start()")
        }
    },
    {
        name: "start() throws, naming hs_menu-gt, when hs_menu-gt is not loaded",
        run: (t) => {
            // hs_menu-gt is hidden from hs.spoons for this call only, and put back at once.
            const menu = hs.spoons["hs_menu-gt"]
            t.cleanup(() => { hs.spoons["hs_menu-gt"] = menu })
            hs.spoons["hs_menu-gt"] = undefined
            let message = null
            try { t.spoon.start() } catch (e) { message = e.message }
            hs.spoons["hs_menu-gt"] = menu
            t.assert.ok(message && message.includes("needs hs_menu-gt, which is not loaded"), `the error: ${message}`)
        }
    }
]
